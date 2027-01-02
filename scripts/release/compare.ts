// Compares two versions of a package and says why a copy of the first may not move to the second
// by itself. It may when every sign-in stays the same and every tool the first has is still there
// with the same input and the same approval. Whatever cannot be compared counts as a difference.
//
// A version may have stopped offering any tool because the service removed something from its API
// description that the version names. Then both are compared once more on the description with those
// places put back (put-back.ts), so that what such a version offered before is what counts.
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
  /** The API descriptions it reads, each with the places in it that the package changes. */
  readonly described?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** The inputs the package fills in from the linked account. */
  readonly fills?: ReadonlyArray<{ readonly in: string; readonly name: string }>;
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
      else if (!isDeepStrictEqual(now.reaches ?? [], tool.reaches ?? []))
        found.push(`${method}: ${name} goes to another address (${(now.reaches ?? []).join(", ") || "none seen"} instead of ${(tool.reaches ?? []).join(", ") || "none seen"})`);
      else if (!isDeepStrictEqual(declaration(now), declaration(tool)))
        found.push(`${method}: ${name} takes or returns something else`);
    }
    // A new tool that may change something has to be seen asking.
    for (const [name, tool] of Object.entries(next.tools))
      if (old.tools[name] === undefined && tool.readOnly !== true && tool.approval !== "asks") found.push(`${method}: new tool ${name} may make changes without asking`);
  }
  return found;
};

const offersNothing = ({ listings }: Description) =>
  Object.values(listings).length > 0 && Object.values(listings).every(({ problem, tools }) => problem !== undefined && Object.keys(tools).length === 0);
const offersAll = ({ listings }: Description) =>
  Object.values(listings).length > 0 && Object.values(listings).every(({ problem, tools }) => problem === undefined && Object.keys(tools).length > 0);

const containers: Record<string, string> = { header: "headers", query: "query", cookie: "cookies" };
/** A tool's input schema without the fields the package fills in from the linked account. */
const withoutFilled = (schema: Json, fills: NonNullable<Description["fills"]>): Json => {
  const result = structuredClone(schema);
  for (const variant of [result, ...(Array.isArray(result.anyOf) ? result.anyOf : [])]) {
    const input = variant?.properties?.input;
    for (const { in: place, name } of fills) {
      const container = containers[place];
      const fields = container === undefined ? undefined : input?.properties?.[container];
      if (fields?.properties === undefined) continue;
      const same = (field: string) => (place === "header" ? field.toLowerCase() === name.toLowerCase() : field === name);
      for (const field of Object.keys(fields.properties)) if (same(field)) delete fields.properties[field];
      if (Array.isArray(fields.required)) fields.required = fields.required.filter((field: string) => !same(field));
      if (Object.keys(fields.properties).length > 0) continue;
      delete input.properties[container!];
      if (Array.isArray(input.required)) input.required = input.required.filter((field: string) => field !== container);
    }
  }
  return result;
};

const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const names = (value: unknown) => [...((value as string[] | undefined) ?? [])].sort();
/** Whether a schema is the same, or only takes further fields that may be left out. */
const takesAtLeast = (now: unknown, old: unknown): boolean => {
  if (isDeepStrictEqual(now, old)) return true;
  if (Array.isArray(now) && Array.isArray(old)) return now.length === old.length && old.every((item, at) => takesAtLeast(now[at], item));
  if (!isObject(now) || !isObject(old)) return false;
  return [...new Set([...Object.keys(now), ...Object.keys(old)])].every((key) => {
    if (key === "required") return isDeepStrictEqual(names(now[key]), names(old[key]));
    // A definition nothing points to has no effect, and a changed pointer is a difference itself.
    if (key === "$defs") return Object.entries<Json>(now[key] ?? {}).every(([name, item]) => old[key]?.[name] === undefined || takesAtLeast(item, old[key][name]));
    if (key !== "properties") return Object.hasOwn(now, key) && Object.hasOwn(old, key) && takesAtLeast(now[key], old[key]);
    const before = (old[key] ?? {}) as Json;
    const after = (now[key] ?? {}) as Json;
    const added = Object.keys(after).filter((name) => !Object.hasOwn(before, name));
    // Where any field was accepted before, naming one may refuse what it took.
    if (added.length > 0 && old.additionalProperties !== false) return false;
    return Object.entries(before).every(([name, item]) => Object.hasOwn(after, name) && takesAtLeast(after[name], item));
  });
};

/**
 * Compares a version that offers nothing any more with the one that repairs it. `then` holds both on
 * the description with the removed places put back, `today` the later one as it is. The tools it has
 * today must be the ones it has there. Each must have been there before, with the same approval,
 * which has to be seen when the tool may change something, and the same addresses. Its input may lose
 * only what the package fills in itself, and gain only fields that may be left out. `accepted` names
 * the tools whose other input changes a person has looked at; everything else about them still counts.
 */
export const differencesAfterRepair = (then: readonly [Description, Description], today: Description, accepted: ReadonlyArray<string> = []): ReadonlyArray<string> => {
  const [before, after] = then;
  if (!offersAll(before) || !offersAll(after) || !offersAll(today)) return ["its tools could not all be listed, also with what the service removed put back"];
  const fills = after.fills ?? [];
  const found = differences({ ...before, listings: {} }, { ...after, listings: {} }).concat(differences({ ...after, listings: {} }, { ...today, listings: {} }));
  for (const method of new Set([...Object.keys(before.listings), ...Object.keys(after.listings), ...Object.keys(today.listings)])) {
    const old = before.listings[method]?.tools;
    const put = after.listings[method]?.tools;
    const now = today.listings[method]?.tools;
    if (old === undefined || put === undefined || now === undefined) {
      found.push(`${method}: not in every version`);
      continue;
    }
    for (const name of Object.keys(old)) if (put[name] === undefined) found.push(`${method}: ${name} is gone`);
    for (const [name, tool] of Object.entries(now)) {
      const same = put[name];
      const earlier = old[name];
      if (same === undefined || same.approval !== tool.approval || !isDeepStrictEqual(same.reaches ?? [], tool.reaches ?? []) || !isDeepStrictEqual(declaration(same), declaration(tool)))
        found.push(`${method}: ${name} depends on what the service removed`);
      else if (earlier === undefined) found.push(`${method}: new tool ${name}`);
      else if (earlier.approval !== tool.approval) found.push(`${method}: ${name} ${earlier.approval === "asks" ? "no longer asks" : "may ask differently"} for approval`);
      else if (tool.readOnly !== true && tool.approval === "unknown") found.push(`${method}: ${name} may make changes and was not seen asking or not asking for approval`);
      else if (!isDeepStrictEqual(earlier.reaches ?? [], tool.reaches ?? [])) found.push(`${method}: ${name} goes to another address`);
      else {
        const { inputSchema: oldInput, ...oldRest } = declaration(earlier);
        const { inputSchema: newInput, ...newRest } = declaration(tool);
        if (!isDeepStrictEqual(oldRest, newRest) || !(accepted.includes(name) || takesAtLeast(withoutFilled(newInput as Json, fills), withoutFilled(oldInput as Json, fills))))
          found.push(`${method}: ${name} takes or returns something else`);
      }
    }
  }
  return found;
};

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "icon.ts")
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));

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
export interface Comparison {
  /** Why a copy of the first may not move to the second. */
  readonly reasons: ReadonlyArray<string>;
  /** The first offers no tool any more, so no copy of it has one to lose. */
  readonly offeredNothing: boolean;
}

/** Describes both versions against the same API descriptions, each with the release it pins. */
export const compareVersions = async (before: string, after: string, accepted: ReadonlyArray<string> = []): Promise<Comparison> => {
  const held = (reason: string): Comparison => ({ reasons: [reason], offeredNothing: false });
  const names = standInTools([before, after].flatMap(sources), packageName(after));
  if (names.length > mostTools) return held(`it names more tools than can be compared (${names.length})`);
  // Not at the top: signing the update list loads this file before anything is installed.
  const { approvalRules, asksAtLeastAsMuch } = await import("./approvals.ts");
  const work = mkdtempSync(join(tmpdir(), "executor-apps-compare-"));
  try {
    mkdirSync(join(work, "answers"));
    writeFileSync(join(work, "names.json"), JSON.stringify(names));
    const dirs: string[] = [];
    for (const [name, source] of [["before", before], ["after", after]] as const) {
      const dir = join(work, name);
      cpSync(source, dir, { recursive: true, filter: (path) => !path.includes("/node_modules") });
      if (!existsSync(join(dir, "index.ts"))) return held(`${name}: no index.ts`);
      await run("bun", ["install", "--silent", "--ignore-scripts"], { cwd: dir, timeout: 120_000 });
      // Some `apps` releases leave this one to the host that installs them.
      if (!existsSync(join(dir, "node_modules/@modelcontextprotocol/sdk")))
        await run("bun", ["add", "--silent", "--ignore-scripts", `@modelcontextprotocol/sdk@${sdkVersion}`], { cwd: dir, timeout: 120_000 });
      dirs.push(dir);
    }
    const describe = async (...removed: ReadonlyArray<string>) => {
      const both: Description[] = [];
      for (const dir of dirs) {
        const output = `${dir}.json`;
        await run("bun", [join(import.meta.dirname, "describe.ts"), dir, join(work, "answers"), join(work, "names.json"), output, ...removed], { timeout: 600_000 });
        both.push(JSON.parse(readFileSync(output, "utf8")) as Description);
      }
      return both as [Description, Description];
    };
    const today = await describe();
    const offeredNothing = offersNothing(today[0]);
    const places: Record<string, string[]> = {};
    for (const { described } of today) for (const [url, paths] of Object.entries(described ?? {})) places[url] = [...new Set([...(places[url] ?? []), ...paths])];
    let found: string[];
    if (offeredNothing && offersAll(today[1]) && Object.values(places).some((paths) => paths.length > 0)) {
      writeFileSync(join(work, "removed.json"), JSON.stringify(places));
      found = [...differencesAfterRepair(await describe(join(work, "removed.json")), today[1], accepted)];
    } else found = [...differences(...today)];
    const sameCode = isDeepStrictEqual(sources(before).sort(), sources(after).sort());
    if (!sameCode && !asksAtLeastAsMuch(approvalRules(sources(before)), approvalRules(sources(after)))) found.push("its approval rules cannot be judged, or changed");
    return { reasons: found, offeredNothing };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};
