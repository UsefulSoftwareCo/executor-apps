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
    // A probe may not find an input a tool accepts, and then cannot see whether it asks. Such a new
    // tool is taken to ask only when every other tool that makes changes was seen to.
    const writes = Object.values(next.tools).filter((tool) => tool.readOnly !== true && tool.approval !== "unknown");
    const writesAsk = writes.length > 0 && writes.every((tool) => tool.approval === "asks");
    for (const [name, tool] of Object.entries(next.tools))
      if (old.tools[name] === undefined && tool.readOnly !== true && tool.approval !== "asks" && !(tool.approval === "unknown" && writesAsk))
        found.push(`${method}: new tool ${name} may make changes without asking`);
  }
  return found;
};

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "icon.ts")
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));

/** Lines that decide when a call asks for approval, without comments and layout. */
const approvalLines = (dir: string) =>
  sources(dir)
    .flatMap((text) => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu, "").split("\n"))
    .filter((line) => /approval|\balways\b|\bnever\b|readOnlyHint|destructiveHint|toolAnnotations/iu.test(line) && !/^\s*(import|\})/u.test(line) && !/description:/u.test(line))
    .map((line) => line.replace(/\s+/gu, ""))
    .sort();

/** Whether every line that decided before still does, and any new one only asks every time. */
export const asksAtLeastAsMuch = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
  const left = [...after];
  for (const line of before) {
    const at = left.indexOf(line);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return left.every((line) => line === "approval:always(),");
};

/** Names a package's own code mentions, which the stand-in MCP server then offers. */
const mentioned = (dirs: ReadonlyArray<string>) => [
  "list_things",
  "create_thing",
  ...new Set(dirs.flatMap(sources).flatMap((text) => [...text.matchAll(/["'`]([A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)+)["'`]/gu)].map(([, name]) => name!))),
];

const run = promisify(execFile);
const sdkVersion = (JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8")) as Json).devDependencies["@modelcontextprotocol/sdk"] as string;
/** Describes both versions against the same API descriptions, each with the release it pins. */
export const compareVersions = async (before: string, after: string): Promise<ReadonlyArray<string>> => {
  const work = mkdtempSync(join(tmpdir(), "executor-apps-compare-"));
  try {
    mkdirSync(join(work, "answers"));
    writeFileSync(join(work, "names.json"), JSON.stringify(mentioned([before, after])));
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
    if (!asksAtLeastAsMuch(approvalLines(before), approvalLines(after))) found.push("its code decides about approvals differently");
    return found;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};
