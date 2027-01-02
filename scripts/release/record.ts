// Which earlier versions of an app its current version may replace by itself, for apps people
// installed and never edited. The record names every version by a digest of its files.
// Usage: bun scripts/release/record.ts [--versions <file>] <package>...
//          compares and writes catalog/updates/<package>.json; <file> holds "<package> <commit>" lines
//          and limits what is compared, the rest is held as not compared
//        bun scripts/release/record.ts --check <package>...
//          fails when a record lets a version move that the comparison does not
// A package without a record for its current files is still published; no installed app follows it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { compareVersions } from "./compare.ts";

const root = join(import.meta.dirname, "../..");

export interface UpdateRecord {
  /** The version this record was made for. */
  readonly digest: string;
  /** Earlier versions whose untouched copies may move to it. */
  readonly follows: ReadonlyArray<string>;
  /** Earlier versions whose copies stay, each with the reasons. */
  readonly holds: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Those of `follows` that offer no tool any more: a copy of one has none to lose. */
  readonly offeredNothing?: ReadonlyArray<string>;
}

/** The files the feed publishes for a package, in path order. */
export const packageFiles = (dir: string, base = dir): ReadonlyArray<{ readonly path: string; readonly content: string }> =>
  readdirSync(dir)
    .flatMap((name) => {
      if (name === "node_modules" || name === ".DS_Store") return [];
      const path = join(dir, name);
      return statSync(path).isDirectory() ? packageFiles(path, base) : [{ path: relative(base, path), content: new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)) }];
    })
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

/** SHA-256 of the files as JSON `[path, content]` pairs in path order. Executor computes the same. */
export const digestOf = (files: ReadonlyArray<{ readonly path: string; readonly content: string }>) =>
  createHash("sha256").update(JSON.stringify(files.map(({ path, content }) => [path, content]))).digest("hex");

const recordPath = (name: string) => join(root, "catalog/updates", `${name}.json`);
export const readRecord = (name: string): UpdateRecord | undefined =>
  existsSync(recordPath(name)) ? (JSON.parse(readFileSync(recordPath(name), "utf8")) as UpdateRecord) : undefined;

/** Every version of a package `main` ever published, one directory each, without the current one. */
const earlierVersions = (name: string, current: string, into: string) => {
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const seen = new Map<string, string>();
  for (const commit of git("log", "--first-parent", "--format=%H", "origin/main", "--", `packages/${name}`).trim().split("\n").filter(Boolean)) {
    if (git("ls-tree", commit, `packages/${name}/index.ts`) === "") continue;
    const dir = join(into, commit);
    mkdirSync(dir);
    execFileSync("tar", ["-x", "--strip-components=2", "-C", dir], { input: execFileSync("git", ["-C", root, "archive", commit, `packages/${name}`], { maxBuffer: 256 * 1024 * 1024 }) });
    const digest = digestOf(packageFiles(dir));
    if (digest !== current && !seen.has(digest)) seen.set(digest, dir);
  }
  return seen;
};

const notCompared = "not compared";

/**
 * Input changes a person has looked at, in accepted.json: package, the exact version moved to, and
 * the tools. They count only for earlier versions that offer no tool any more (compare.ts).
 */
const acceptedFor = (name: string, digest: string): ReadonlyArray<string> => {
  const entry = (JSON.parse(readFileSync(join(import.meta.dirname, "accepted.json"), "utf8")) as Record<string, { readonly to: string; readonly tools: ReadonlyArray<string> }>)[name];
  return entry?.to === digest ? entry.tools : [];
};

/** CI compares several versions at once; a shared computer does one after another. */
const places = process.env.CI === undefined ? 1 : 4;
const waiting: Array<() => void> = [];
let busy = 0;
const inTurn = async <A>(work: () => Promise<A>): Promise<A> => {
  if (busy >= places) await new Promise<void>((resolve) => waiting.push(resolve));
  else busy += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) busy -= 1;
    else next();
  }
};

/** Compares the earlier versions `wanted` picks, by commit and digest, and holds the others. */
export const recordOf = async (name: string, wanted: (commit: string, digest: string) => boolean): Promise<UpdateRecord> => {
  const dir = join(root, "packages", name);
  const digest = digestOf(packageFiles(dir));
  const work = mkdtempSync(join(tmpdir(), "executor-apps-record-"));
  try {
    const follows: string[] = [];
    const holds: Record<string, ReadonlyArray<string>> = {};
    const offeredNothing: string[] = [];
    const judged = await Promise.all(
      [...earlierVersions(name, digest, work)].map(async ([earlier, source]) => {
        if (!wanted(basename(source), earlier)) return [earlier, [notCompared], false] as const;
        const { reasons, offeredNothing } = await inTurn(() => compareVersions(source, dir, acceptedFor(name, digest))).catch((error: unknown) => ({ offeredNothing: false, reasons: [`could not be compared: ${String(error).split("\n")[0]!.slice(0, 200)}`] }));
        return [earlier, reasons, offeredNothing] as const;
      }),
    );
    for (const [earlier, reasons, nothing] of judged) {
      if (reasons.length === 0) {
        follows.push(earlier);
        if (nothing) offeredNothing.push(earlier);
      }
      else holds[earlier] = reasons.length > 5 ? [...reasons.slice(0, 5), `and ${reasons.length - 5} more`] : reasons;
    }
    return { digest, follows: follows.sort(), holds: Object.fromEntries(Object.entries(holds).sort(([a], [b]) => (a < b ? -1 : 1))), ...(offeredNothing.length === 0 ? {} : { offeredNothing: offeredNothing.sort() }) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: { check: { type: "boolean", default: false }, versions: { type: "string" } },
    allowPositionals: true,
  });
  if (positionals.length === 0) throw new Error("Usage: bun scripts/release/record.ts [--check | --versions <file>] <package>...");
  const chosen = values.versions === undefined ? undefined : new Set(readFileSync(values.versions, "utf8").split("\n"));
  const isChosen = (name: string, commit: string) => chosen === undefined || [...chosen].some((line) => line.startsWith(`${name} `) && commit.startsWith(line.slice(name.length + 1)));
  let failed = false;
  const one = async (name: string) => {
    if (!values.check) {
      const found = await recordOf(name, (commit) => isChosen(name, commit));
      mkdirSync(join(root, "catalog/updates"), { recursive: true });
      writeFileSync(recordPath(name), `${JSON.stringify(found, null, 2)}\n`);
      console.log(`${name}: follows ${found.follows.length}, holds ${Object.keys(found.holds).length}`);
      return;
    }
    const recorded = readRecord(name);
    if (recorded === undefined || !existsSync(join(root, "packages", name)) || recorded.digest !== digestOf(packageFiles(join(root, "packages", name)))) {
      console.log(`${name}: no record for these files, so installed copies stay on their version`);
      return;
    }
    const found = await recordOf(name, (_commit, digest) => recorded.follows.includes(digest));
    const unproven = recorded.follows.filter((digest) => !found.follows.includes(digest));
    const offering = (recorded.offeredNothing ?? []).filter((digest) => !(found.offeredNothing ?? []).includes(digest));
    for (const digest of offering) console.error(`${name}: ${digest.slice(0, 12)} is recorded as offering no tool, which the comparison does not find`);
    for (const digest of unproven) console.error(`${name}: ${digest.slice(0, 12)} may not move by itself: ${(found.holds[digest] ?? ["main never published it"]).join("; ")}`);
    if (unproven.length + offering.length > 0) failed = true;
    else console.log(`${name}: ${recorded.follows.length} earlier versions checked`);
  };
  // A few packages at a time, so that their earlier versions don't all lie on the disk at once.
  const queue = [...positionals];
  await Promise.all(Array.from({ length: places }, async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) await one(name);
  }));
  process.exit(failed ? 1 : 0);
}
