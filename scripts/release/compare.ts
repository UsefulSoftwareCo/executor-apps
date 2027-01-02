// Compares two versions of a package and says why a copy of the first may not move to the second
// by itself. It may when every sign-in stays the same and every tool the first has is still there
// with the same input and the same approval, seen in both, and every new tool asks for approval or
// only reads. Whatever cannot be compared counts as a difference.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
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
const declaration = ({ kindConfirmed: _kindConfirmed, reaches: _reaches, inputSchema, ...tool }: Json) => ({
  ...(withoutHelp(tool) as Json),
  inputSchema: withoutHelp(inputSchema),
});

/** A call that never showed the tool's approval proves nothing, so two of them are not the same. */
const unseen = ({ approval }: Json) => !["asks", "runs", "blocked"].includes(approval);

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
      else if (unseen(now) || unseen(tool)) found.push(`${method}: ${name} was not seen asking or not asking for approval`);
      else if (now.approval !== tool.approval) found.push(`${method}: ${name} ${tool.approval === "asks" ? "no longer asks" : "may ask differently"} for approval`);
      else if (!isDeepStrictEqual(now.reaches ?? [], tool.reaches ?? []))
        found.push(`${method}: ${name} goes to another address (${(now.reaches ?? []).join(", ") || "none seen"} instead of ${(tool.reaches ?? []).join(", ") || "none seen"})`);
      else if (!isDeepStrictEqual(declaration(now), declaration(tool)))
        found.push(`${method}: ${name} takes or returns something else`);
    }
    for (const [name, tool] of Object.entries(next.tools)) {
      if (old.tools[name] !== undefined) continue;
      if (tool.approval === "asks") continue;
      if (unseen(tool)) found.push(`${method}: new tool ${name} was not seen asking or not asking for approval`);
      // `kindConfirmed`: the app's code or the protocol says so, not only a service's own hint.
      else if (tool.readOnly !== true || tool.kindConfirmed !== true) found.push(`${method}: new tool ${name} may make changes without asking`);
    }
  }
  return found;
};

/** Whether no sign-in of the first loads any tool, and the second lists all of its own, each with its approval seen. */
export const nothingToLose = (before: Description, after: Description) => {
  const methods = Object.keys(before.listings);
  return (
    methods.length > 0 &&
    isDeepStrictEqual([...methods].sort(), Object.keys(after.listings).sort()) &&
    Object.values(before.listings).every(({ problem, tools }) => problem !== undefined && Object.keys(tools).length === 0) &&
    Object.values(after.listings).every(({ problem, tools }) => problem === undefined && Object.keys(tools).length > 0 && !Object.values(tools).some(unseen))
  );
};

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "icon.ts")
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));

/**
 * All that decides what a package's tools do, except the `apps` release: its code, the data beside
 * it, and its other dependencies. A rule one call cannot judge is the same only when this is.
 */
export const behaviour = (dir: string) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .map((entry) => ({ entry, path: relative(dir, join(entry.parentPath, entry.name)) }))
    .filter(({ entry, path }) => entry.isFile() && !path.split("/").includes("node_modules") && !["icon.ts", "README.md"].includes(path) && !path.endsWith(".test.ts"))
    .map(({ path }) => {
      const text = readFileSync(join(dir, path), "utf8");
      if (path !== "package.json") return [path, text];
      const { name: _name, version: _version, description: _description, executor: _executor, dependencies: { apps: _apps, ...others } = {} as Json, ...rest } = JSON.parse(text) as Json;
      return [path, { ...rest, dependencies: others }];
    })
    .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));

/**
 * The tools the stand-in MCP server offers: every name the package's own code treats in some way,
 * and names in each common style. The real server's tools are not ours to compare: they reach both
 * versions alike.
 */
const mostTools = 3000;
export const standInTools = (texts: ReadonlyArray<string>, name: string) => {
  const id = "[A-Za-z_][A-Za-z0-9_.-]*";
  const quoted = texts.flatMap((text) => [...text.matchAll(new RegExp(`["'\`](${id})["'\`]`, "gu"))].map(([, found]) => found!));
  const keys = texts.flatMap((text) => [...text.matchAll(new RegExp(`(?:^|[{,\\s])(${id})\\s*:\\s*["'](?:query|mutation)["']`, "gu"))].map(([, found]) => found!));
  const prefix = name.replaceAll("-", "_");
  const styles = ["search", "fetch", "list_things", "create_thing", "delete-thing", "getThing", "UpdateThing", "things.list", `${prefix}_list_things`, `${prefix}-create-thing`, `${name}.get`];
  return [...new Set([...styles, ...quoted.filter((found) => found.length <= 128), ...keys])];
};

const packageName = (dir: string) => ((JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Json).name as string).replace("@executor.sh/", "");
const run = promisify(execFile);
const sdkVersion = (JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8")) as Json).devDependencies["@modelcontextprotocol/sdk"] as string;
/**
 * Describes both versions against the same API descriptions, each with the release it pins. The tools
 * of a pair a person compared (`byHand`) count only when the first still loads any.
 */
export const compareVersions = async (before: string, after: string, byHand = false): Promise<ReadonlyArray<string>> => {
  const names = standInTools([before, after].flatMap(sources), packageName(after));
  if (names.length > mostTools) return [`it names more tools than can be compared (${names.length})`];
  // Not at the top: signing the update list loads this file before anything is installed.
  const { approvalRules, asksAtLeastAsMuch } = await import("./approvals.ts");
  const work = mkdtempSync(join(tmpdir(), "executor-apps-compare-"));
  try {
    mkdirSync(join(work, "answers"));
    writeFileSync(join(work, "names.json"), JSON.stringify(names));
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
    const [from, to] = described as [Description, Description];
    const found = [...(byHand && nothingToLose(from, to) ? differences({ ...from, listings: {} }, { ...to, listings: {} }) : differences(from, to))];
    if (!isDeepStrictEqual(behaviour(before), behaviour(after)) && !asksAtLeastAsMuch(approvalRules(sources(before)), approvalRules(sources(after)))) found.push("its approval rules cannot be judged, or changed");
    return found;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};
