// Compares two versions of a package and says why a copy of the first may not move to the second
// by itself. It may when every sign-in stays the same and every tool the first has is still there
// with the same input and the same approval. Whatever cannot be compared counts as a difference.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

type Json = Record<string, any>;
export interface Description {
  readonly requirements: Json;
  /** MCP servers, and where API descriptions come from. */
  readonly addresses: ReadonlyArray<string>;
  readonly listings: Record<string, { readonly problem?: string; readonly tools: Record<string, Json> }>;
}

const help = new Set(["title", "description", "guide", "clientGuide"]);
/** Notes a schema may carry that accept and refuse the same input. */
const notes = new Set(["deprecated", "examples"]);
const withoutHelp = (value: unknown, inFields = false): unknown => {
  if (Array.isArray(value)) return value.map((item) => withoutHelp(item, inFields));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => inFields || !(notes.has(key) || (help.has(key) && typeof item === "string")))
      .map(([key, item]) => [key, withoutHelp(item, key === "properties")]),
  );
};

/** The parts of what a version requires that its linked accounts and stored data depend on. */
const needs = ({ accounts, sql, database, events }: Json) => ({
  accounts: withoutHelp(
    Object.fromEntries(
      (["app", "user"] as const).map((scope) => [
        scope,
        Object.fromEntries(
          Object.entries<Json>(accounts[scope] ?? {}).map(([slot, { definition, cardinality }]) => [
            slot,
            { cardinality, name: definition.name, auth: definition.auth, hosts: [...(definition.hosts ?? [])].sort() },
          ]),
        ),
      ]),
    ),
  ),
  sql: sql ?? false,
  database: database ?? null,
  events: events ?? {},
});

/**
 * What a call of the tool depends on. `kindConfirmed` is left out: it only tells an agent how sure
 * `readOnly` is, and later `apps` releases state it for tools that did not change.
 */
const declaration = ({ kindConfirmed: _kindConfirmed, inputSchema, ...tool }: Json) => ({
  ...(withoutHelp(tool) as Json),
  inputSchema: withoutHelp(inputSchema),
});

export const differences = (before: Description, after: Description): ReadonlyArray<string> => {
  const found: string[] = [];
  const from = needs(before.requirements);
  const to = needs(after.requirements);
  if (!isDeepStrictEqual(from.accounts, to.accounts)) found.push("its sign-in, service addresses or account setup differ");
  if (!isDeepStrictEqual(before.addresses, after.addresses)) found.push(`it talks to other addresses (${after.addresses.join(", ")} instead of ${before.addresses.join(", ")})`);
  if (!isDeepStrictEqual([from.sql, from.database, from.events], [to.sql, to.database, to.events])) found.push("its stored data or events differ");
  for (const [method, old] of Object.entries(before.listings)) {
    const next = after.listings[method];
    if (next === undefined) {
      found.push(`${method}: gone`);
      continue;
    }
    if (old.problem !== undefined || next.problem !== undefined) {
      found.push(`${method}: its tools could not all be listed (${next.problem === undefined ? `earlier version: ${old.problem}` : next.problem})`);
      continue;
    }
    for (const [name, tool] of Object.entries(old.tools)) {
      const now = next.tools[name];
      if (now === undefined) found.push(`${method}: ${name} is gone`);
      else if (now.approval !== tool.approval) found.push(`${method}: ${name} ${tool.approval === "asks" ? "no longer asks" : "may ask differently"} for approval`);
      else if (!isDeepStrictEqual(declaration(now), declaration(tool)))
        found.push(`${method}: ${name} takes or returns something else`);
    }
    // A new tool that may change something has to be seen asking.
    for (const [name, tool] of Object.entries(next.tools))
      if (old.tools[name] === undefined && tool.readOnly !== true && tool.approval !== "asks") found.push(`${method}: new tool ${name} may make changes without asking`);
  }
  return found;
};

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "icon.ts")
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));

/** Reads one expression from `at` to the comma or bracket that ends it, skipping text and brackets. */
const expression = (text: string, at: number): readonly [string, number] => {
  let depth = 0;
  let quote = "";
  for (let to = at; to < text.length; to += 1) {
    const letter = text[to]!;
    if (quote !== "") {
      if (letter === "\\") to += 1;
      else if (letter === quote) quote = "";
    } else if (letter === '"' || letter === "'" || letter === "`") quote = letter;
    else if ("([{".includes(letter)) depth += 1;
    else if (")]}".includes(letter) || (letter === "," && depth === 0) || (letter === ";" && depth === 0)) {
      if (depth === 0) return [text.slice(at, to), to];
      depth -= 1;
    }
  }
  return [text.slice(at), text.length];
};

/** The same text with everything in quotes blanked, so that words in it are not taken for code. */
const withoutQuotes = (text: string) => {
  let quote = "";
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const letter = text[at]!;
    if (quote === "") {
      if (letter === '"' || letter === "'" || letter === "`") quote = letter;
      out += letter;
    } else if (letter === "\\") {
      out += "  ";
      at += 1;
    } else {
      if (letter === quote) quote = "";
      out += quote === "" ? letter : " ";
    }
  }
  return out;
};

/** One spelling for a rule: no layout, no needless brackets, and the same name for the tool. */
const spelled = (rule: string) => {
  const plain = rule.replace(/\s+/gu, "").replace(/,$/u, "");
  const [, parameter, body] = /^\((\w+)\)=>(.*)$/u.exec(plain) ?? [];
  if (parameter === undefined || body === undefined) return plain;
  const inner = body.startsWith("(") && expression(body, 1)[1] === body.length - 1 ? body.slice(1, -1) : body;
  return `(tool)=>${inner.replace(new RegExp(`\\b${parameter}\\b`, "gu"), "tool")}`;
};

/** Every rule in a package's code that decides when a call asks for approval, without its layout. */
export const approvalRules = (texts: ReadonlyArray<string>) => {
  const rules: string[] = [];
  for (const source of texts) {
    const text = source.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gmu, "").replace(/^import[\s\S]*?from\s*["'][^"']+["'];?$/gmu, "");
    for (const { index, 0: found } of withoutQuotes(text).matchAll(/\bwithApprovals\s*\(|\bapproval\s*:|\bwithApproval\s*\(/gu)) {
      let at = index + found.length;
      let last = "";
      if (found.endsWith(":")) last = expression(text, at)[0];
      else
        for (;;) {
          const [argument, end] = expression(text, at);
          if (argument.trim() !== "") last = argument;
          if (text[end] !== ",") break;
          at = end + 1;
        }
      rules.push(spelled(last));
    }
  }
  return rules.sort();
};

const always = /^always\(\)$/u;
/** Rules one call shows: ask always, or ask when the tool makes changes. */
const plainRules = [
  always,
  /^\(tool\)=>tool\.kind==="mutation"\?always\(\):undefined$/u,
  /^\(tool\)=>toolAnnotations\(tool\)\?\.readOnlyHint===true\?undefined:always\(\)$/u,
];

/**
 * Whether calls ask for approval at least as often. A rule that looks at anything but the kind of
 * tool, such as its name or input, cannot be judged from outside.
 */
export const asksAtLeastAsMuch = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
  if (![...before, ...after].every((rule) => plainRules.some((plain) => plain.test(rule)))) return false;
  const left = [...after];
  for (const rule of before) {
    const at = left.indexOf(rule);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return left.every((rule) => always.test(rule));
};

/**
 * The tools the stand-in MCP server offers: every name the package's own code treats in some way,
 * and names in each common style. The real server's tools are not ours to compare: they reach both
 * versions alike.
 */
export const standInTools = (texts: ReadonlyArray<string>, name: string) => {
  const id = "[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*";
  const quoted = texts.flatMap((text) => [...text.matchAll(new RegExp(`["'\`](${id})["'\`]`, "gu"))].map(([, found]) => found!));
  const keys = texts.flatMap((text) => [...text.matchAll(new RegExp(`(?:^|[{,\\s])(${id})\\s*:\\s*["'](?:query|mutation)["']`, "gu"))].map(([, found]) => found!));
  const prefix = name.replaceAll("-", "_");
  const styles = ["search", "fetch", "list_things", "create_thing", "delete-thing", "getThing", "UpdateThing", "things.list", `${prefix}_list_things`, `${prefix}-create-thing`, `${name}.get`];
  return [...new Set([...styles, ...quoted.filter((found) => found.length <= 64), ...keys])].slice(0, 600);
};

const packageName = (dir: string) => ((JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Json).name as string).replace("@executor.sh/", "");
const run = promisify(execFile);
const sdkVersion = (JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8")) as Json).devDependencies["@modelcontextprotocol/sdk"] as string;
/** Describes both versions against the same API descriptions, each with the release it pins. */
export const compareVersions = async (before: string, after: string): Promise<ReadonlyArray<string>> => {
  const work = mkdtempSync(join(tmpdir(), "executor-apps-compare-"));
  try {
    mkdirSync(join(work, "answers"));
    writeFileSync(join(work, "names.json"), JSON.stringify(standInTools([before, after].flatMap(sources), packageName(after))));
    const described: Description[] = [];
    for (const [name, source] of [["before", before], ["after", after]] as const) {
      const dir = join(work, name);
      cpSync(source, dir, { recursive: true, filter: (path) => !path.includes("/node_modules") });
      if (!existsSync(join(dir, "index.ts"))) return [`${name}: no index.ts`];
      await run("bun", ["install", "--silent", "--ignore-scripts"], { cwd: dir, timeout: 120_000 });
      // Some `apps` releases leave this one to the host that installs them.
      if (!existsSync(join(dir, "node_modules/@modelcontextprotocol/sdk")))
        await run("bun", ["add", "--silent", "--ignore-scripts", `@modelcontextprotocol/sdk@${sdkVersion}`], { cwd: dir, timeout: 120_000 });
      const output = join(work, `${name}.json`);
      await run("bun", [join(import.meta.dirname, "describe.ts"), dir, join(work, "answers"), join(work, "names.json"), output], { timeout: 600_000 });
      described.push(JSON.parse(readFileSync(output, "utf8")) as Description);
    }
    const found = [...differences(described[0]!, described[1]!)];
    const sameCode = isDeepStrictEqual(sources(before).sort(), sources(after).sort());
    if (!sameCode && !asksAtLeastAsMuch(approvalRules(sources(before)), approvalRules(sources(after)))) found.push("its approval rules cannot be judged, or changed");
    return found;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};
