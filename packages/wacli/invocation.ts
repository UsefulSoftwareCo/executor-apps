// A wacli command's tool input, read from its help text, and the command line one call becomes.
// Both are pure.
import { array, boolean, number, object, string } from "apps";
import { Predicate } from "effect";

export type FlagType = "bool" | "string" | "int" | "int32" | "float" | "duration" | "strings" | "stringArray" | "ints";

/** One flag as wacli's help prints it. `defaultTrue` marks the switches wacli turns on by default. */
export interface Field {
  readonly name: string;
  readonly type: FlagType;
  readonly help: string;
  readonly defaultTrue: boolean;
}

const typeWords: ReadonlySet<string> = new Set(["string", "int", "int32", "float", "duration", "strings", "stringArray", "ints"]);
const isTypeWord = (word: string): word is FlagType => typeWords.has(word);

// "      --name[=true|false]   help" or "      --name type   help", with "-h, " in front of --help.
const flagLine = /^ {2}(?:-\w, | {4})--([a-z0-9-]+)(\[=true\|false\]| \w+)? {2,}(.*)$/;

/** The flags in a cobra flag block, one per line. A line or type word it can't read throws. */
export const parseFlags = (block: string): Field[] =>
  block.split("\n").map((line) => {
    const match = flagLine.exec(line);
    if (match === null) throw new Error(`cannot read flag line "${line}"`);
    const [, name = "", kind = "", help = ""] = match;
    const word = kind.trim();
    if (kind === "[=true|false]") return { name, type: "bool", help, defaultTrue: help.endsWith("(default true)") };
    if (!isTypeWord(word)) throw new Error(`--${name}: unknown type word "${word}"`);
    return { name, type: word, help, defaultTrue: false };
  });

/** wacli 0.28.0's Global Flags block, which every command's help ends with. */
export const globalFlagsHelp = `      --account string           named account from config.yaml
      --events[=true|false]      emit machine-readable NDJSON lifecycle events on stderr
      --full[=true|false]        disable truncation in table output
      --json[=true|false]        output JSON instead of human-readable text
      --lock-wait duration       wait for the store lock before failing (write commands)
      --read-only[=true|false]   reject commands that intentionally write WhatsApp or the local store (or set WACLI_READONLY=1)
      --store string             store directory (default: $WACLI_STORE_DIR, XDG state dir on Linux, or ~/.wacli)
      --timeout duration         command timeout (non-sync commands) (default 5m0s)`;

export const globalFlags = parseFlags(globalFlagsHelp);

const transport = {
  args: array(string()).optional(),
  files: array(object({ name: string(), content_b64: string() })).optional(),
  stdin_b64: string({
    description:
      "Bytes for wacli's stdin, base64-encoded: a vCard for `send contact --vcard -`, or the answer to a confirmation prompt. `contacts import-system` reads its file from `files`, not stdin.",
  }).optional(),
  timeout_s: number({
    description: "Seconds the gateway lets the run take before it kills it (1 to 300, default 60). Ignored with `background`.",
  }).optional(),
  background: boolean({
    description: "Start the command as a background job and return its `job_id` at once; read its output with `gateway.jobs.read`. For runs over about 120 s and for pairing.",
  }).optional(),
  keep_stdin_open: boolean({
    description: "With `background`, keep the job's stdin open for `gateway.jobs.stdin`, for commands that read stdin as they go.",
  }).optional(),
};

const taken: ReadonlySet<string> = new Set([...globalFlags.map((flag) => flag.name), ...Object.keys(transport)]);

/** A command's own flags, from the `Flags:` block of its help, without `--help`. */
export const fields = (help: string): Field[] => {
  const block = /\nFlags:\n((?:.+\n?)+)/.exec(help)?.[1] ?? "";
  const own = parseFlags(block.trimEnd()).filter((field) => field.name !== "help");
  const clash = own.find((field) => taken.has(field.name));
  if (clash !== undefined) throw new Error(`--${clash.name} has the name of a global flag or transport input`);
  return own;
};

const builder = (field: Field) => {
  switch (field.type) {
    case "bool":
      return boolean({ description: field.help }).optional();
    case "int":
    case "int32":
    case "float":
      return number({ description: field.help }).optional();
    case "string":
    case "duration":
      return string({ description: field.help }).optional();
    case "strings":
    case "stringArray":
      return array(string()).optional();
    case "ints":
      return array(number()).optional();
  }
};

const byName = (list: readonly Field[]) => Object.fromEntries(list.map((field) => [field.name, builder(field)]));

/** A command's input: its own flags, wacli's global flags, then what the gateway takes beside argv. */
export const inputSchema = (own: readonly Field[]) => object({ ...byName(own), ...byName(globalFlags), ...transport });

const flagWords = (field: Field, value: unknown): string[] => {
  if (value === true) return [`--${field.name}`];
  if (value === false) return field.defaultTrue ? [`--${field.name}=false`] : [];
  if (Array.isArray(value)) return value.map((item) => `--${field.name}=${String(item)}`);
  return [`--${field.name}=${String(value)}`];
};

/**
 * wacli's command line for one call: the command's words, each flag given as `--name=value` (own
 * flags in help order, then global flags), then `--` and `args` when there are any.
 */
export const argv = (path: string, own: readonly Field[], input: Readonly<Record<string, unknown>>): string[] => {
  const flags = [...own, ...globalFlags].flatMap((field) =>
    Predicate.isUndefined(input[field.name]) ? [] : flagWords(field, input[field.name]),
  );
  const args = Array.isArray(input.args) ? input.args.map(String) : [];
  const words = path.split(".");
  return args.length === 0 ? [...words, ...flags] : [...words, ...flags, "--", ...args];
};
