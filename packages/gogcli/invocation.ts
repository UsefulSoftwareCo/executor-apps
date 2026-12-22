// A gog command's tool description and input, and the command line one call's input becomes. All pure.
import { Predicate } from "effect";
import { globalFlags, type GogCommand, type GogField } from "./commands.js";

type JsonSchema = { readonly [key: string]: unknown };

/** One input field and the gog argument it fills. */
export interface PlannedField {
  readonly key: string;
  readonly field: GogField;
  readonly positional: boolean;
}

export interface Plan {
  readonly fields: readonly PlannedField[];
  readonly inputSchema: JsonSchema;
}

const camelCase = (name: string) => name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

/** A command's dot path as a tool path: `sheets.delete-dimension` -> `sheets.deleteDimension`. */
export const toolPath = (command: GogCommand) => command.path.split(".").map(camelCase);

/** Inputs the gateway takes beside gog's arguments. */
const transport: Readonly<Record<string, JsonSchema>> = {
  files: {
    type: "array",
    maxItems: 20,
    items: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, pattern: "^[^/\\\\]+$", description: "A plain file name, with no folder." },
        contentBase64: { type: "string", description: "The file's bytes, base64-encoded." },
      },
      required: ["name", "contentBase64"],
      additionalProperties: false,
    },
    description:
      "Files the gateway writes into the run's own folder, gog's working folder, before gog starts. Give gog the plain name wherever it takes a path, such as `localPath: \"q4.pdf\"`; gog's errors show the folder's full path, such as `/tmp/req-…/q4.pdf`. The folder is deleted when the run ends.",
  },
  stdin: { type: "string", description: "Text written to gog's stdin, for flags that read `-`. If stdinBase64 is also given, stdinBase64 is used." },
  stdinBase64: { type: "string", description: "Bytes written to gog's stdin, base64-encoded." },
  timeoutSeconds: {
    type: "integer",
    minimum: 1,
    maximum: 300,
    description:
      "Seconds the gateway lets gog run before it kills the run and the tool fails with status 504 (default 60). Executor ends a code execution after about 60 seconds, so for a run that may take more than about 50 seconds, pass `background: true` instead. Ignored with `background`.",
  },
  background: {
    type: "boolean",
    description:
      "Start gog as a background job and return `{ jobId, startedAt }` at once, for any run that may take more than about 50 seconds, such as `drive.du` on a large Drive. Return the job ID from the code execution before doing anything else with it: the gateway can't list jobs, so a lost ID can't be found again and its job runs on. Read the output with `gateway.jobs.read`, and stop the job with `gateway.jobs.stop`.",
  },
  keepStdinOpen: {
    type: "boolean",
    description:
      "With `background`, or on the three server commands, leave the job's stdin open after `stdin` so you can write more with `gateway.jobs.stdin`, such as JSON-RPC lines to `mcp`. Otherwise stdin closes once `stdin` is written.",
  },
};

const taken = new Set([...Object.keys(transport), ...globalFlags.map((flag) => camelCase(flag.name))]);

/** gog's servers never exit, so they always start as background jobs (TDD D8). */
export const servers: ReadonlySet<string> = new Set(["mcp", "drive.changes.serve", "gmail.settings.watch.serve"]);

const scalar = (type: string) => {
  const goType = type.replace(/^\*/, "");
  if (goType === "bool") return "boolean";
  if (goType === "int" || goType === "int64") return "integer";
  if (goType === "float64") return "number";
  return "string";
};

const typedDefault = (field: GogField, type: string) => {
  if (field.default === undefined || type === "array") return {};
  if (type === "boolean") return field.default === "true" || field.default === "false" ? { default: field.default === "true" } : {};
  if (type === "integer" || type === "number") return Number.isFinite(Number(field.default)) && field.default !== "" ? { default: Number(field.default) } : {};
  return { default: field.default };
};

const fieldSchema = (field: GogField, description: string | undefined): JsonSchema => {
  const array = field.type.startsWith("[]") || field.cumulative === true;
  const item = scalar(field.type.replace(/^\[\]/, ""));
  const type = array ? "array" : item;
  return {
    ...(array ? { type, items: { type: item } } : { type }),
    ...(field.enum !== undefined && type === "string" ? { enum: field.enum } : {}),
    ...typedDefault(field, type),
    ...(description === undefined ? {} : { description }),
  };
};

// Only `account` and `json` keep gog's help on every tool; the app's instructions carry the rest.
const globalDescription = (field: GogField) => {
  if (field.name === "account") return `${field.help}. Always pass it, as an alias or an email: the gateway sets no default account. \`auth.alias.list\` lists the aliases and their emails.`;
  if (field.name === "json") return `${field.help}. The app passes --json unless this is false.`;
  return undefined;
};
const globalSchema = (field: GogField) => ({
  ...fieldSchema(field, globalDescription(field)),
  ...(field.name === "json" ? { default: true } : {}),
});

/**
 * A command's input: its positionals, its flags, the transport inputs, then gog's global flags.
 * A positional or flag whose name a transport input or global flag already has gets `Arg` or
 * `Flag` appended, so `account` always means `--account`.
 */
export const plan = (command: GogCommand): Plan => {
  const fields = [
    ...command.positionals.map((field) => ({ field, positional: true, key: camelCase(field.name), suffix: "Arg" })),
    ...command.flags.map((field) => ({ field, positional: false, key: camelCase(field.name), suffix: "Flag" })),
  ].map(({ field, positional, key, suffix }) => ({ field, positional, key: taken.has(key) ? `${key}${suffix}` : key }));
  const globals = globalFlags.map((field) => ({ field, positional: false, key: camelCase(field.name) }));
  const required = fields.filter(({ field }) => field.required === true).map(({ key }) => key);
  const properties = {
    ...Object.fromEntries(fields.map(({ key, field }) => [key, fieldSchema(field, field.help)])),
    ...transport,
    ...Object.fromEntries(globals.map(({ key, field }) => [key, globalSchema(field)])),
  };
  return {
    fields: [...fields, ...globals],
    inputSchema: { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false },
  };
};

// The app sentences after gog's help (TDD D9). A write can finish after its call fails, and a
// download comes back only from the run's folder, since gog's config folder on the gateway is not writable.
const writeGuidance =
  "Tag what you create with gog's own markers, as the app's instructions list, and before you retry a write that timed out, search for the tag or name.";
const downloadGuidance = {
  out: 'Pass `out: "./"` (or a relative file name) so the file comes back in `files`; gog\'s default folder on the gateway is not writable.',
  "out-dir": 'Pass `outDir: "./"` (or a relative folder name) so the files come back in `files`.',
  "config-only":
    'With `download`, gog writes the attachments to its config folder on the gateway, which is not writable, and this command has no flag to change that; fetch each attachment with `gmail.attachment` and `out: "./"` instead.',
};

// Only gog's MCP server is reachable, over the job's stdin; the serve commands listen on the
// gateway's loopback, which Google can't reach.
const serverGuidance =
  "This command always starts as a background job and returns `{ jobId, startedAt }`; return the job ID from the code execution before doing anything else with it.";
const unreachableGuidance = "It runs on the gateway, but nothing outside the gateway's host can reach it, so it receives nothing.";

/** gog's help and usage word for word, then the app's sentences for servers, writes and downloads. */
// Agents find the app's skill through the tool they are about to call, as in the wacli app.
const skillPointer = "(before a first call, read this app's skill `gogcli`)";

export const description = (command: GogCommand) =>
  [
    command.help,
    command.usage,
    skillPointer,
    ...(servers.has(command.path) ? [serverGuidance] : []),
    ...(servers.has(command.path) && command.path !== "mcp" ? [unreachableGuidance] : []),
    ...(command.read ? [] : [writeGuidance]),
    ...(command.download === undefined ? [] : [downloadGuidance[command.download]]),
  ].join("\n\n");

const words = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [String(value)]);

/**
 * gog's command line for one call: the command words, each given flag as `--name=value` in
 * schema order with global flags last, then `--` and the positionals. `--json` is on unless the
 * input sets `json: false`.
 */
export const argv = (command: GogCommand, input: { readonly [key: string]: unknown }): string[] => {
  const given: { readonly [key: string]: unknown } = { json: true, ...input };
  const { fields } = plan(command);
  const flags = fields
    .filter(({ positional, key }) => !positional && !Predicate.isUndefined(given[key]))
    .flatMap(({ key, field }) => {
      const value = given[key];
      if (value === true) return [`--${field.name}`];
      return words(value).map((word) => `--${field.name}=${word}`);
    });
  const positionals = fields.filter(({ positional, key }) => positional && !Predicate.isUndefined(given[key])).flatMap(({ key }) => words(given[key]));
  const path = command.path.split(".");
  return positionals.length === 0 ? [...path, ...flags] : [...path, ...flags, "--", ...positionals];
};
