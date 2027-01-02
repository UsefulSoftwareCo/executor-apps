// Adds to a built feed what automatic updates need, and signs it. It only reads files: the code of a
// package never runs beside the signing key.
//
// updates/<id>.json: { version: 1, package, digest, releasedAt, follows, holds }: the digest of the
//   app's files, when main got them, and the digests of earlier versions whose untouched copies may,
//   or may not, move to them. Without a record for exactly these files (record.ts) both lists are
//   empty and nothing moves.
//   Executor waits a day after `releasedAt`, so that a mistake is noticed before copies move. A copy
//   that offers no tool any more has none to lose: when that is true of every version that may move,
//   `releasedAt` is a day earlier and nothing waits.
// updates.json: the signed list of those files (sign.ts). Executor moves no installed app without it.
// Usage: CATALOG_UPDATES_KEY=<key> bun scripts/release/updates.ts <feed dir>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digestOf, packageFiles, readRecord, type UpdateRecord } from "./record.ts";
import { sha256, signList } from "./sign.ts";

const root = join(import.meta.dirname, "../..");

/** When the current branch last changed each package, in milliseconds since 1970. */
const changes = () => {
  const changedAt = new Map<string, number>();
  let at = 0;
  const log = execFileSync("git", ["-C", root, "log", "--first-parent", "-m", "--format=@%ct", "--name-only", "--", "packages"], { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });
  for (const line of log.split("\n")) {
    if (line.startsWith("@")) at = Number(line.slice(1)) * 1000;
    const name = /^packages\/([^/]+)\//u.exec(line)?.[1];
    if (name !== undefined && !changedAt.has(name)) changedAt.set(name, at);
  }
  return changedAt;
};

const day = 24 * 60 * 60 * 1000;
/** When copies may start to count the day they wait. */
export const waitsFrom = (changedAt: number, record: Pick<UpdateRecord, "follows" | "offeredNothing"> | undefined) => {
  const follows = record?.follows ?? [];
  return follows.length > 0 && follows.every((digest) => record?.offeredNothing?.includes(digest)) ? changedAt - day : changedAt;
};

export const updatesOf = (id: string, changedAt: number) => {
  const digest = digestOf(packageFiles(join(root, "packages", id)));
  const record = readRecord(id);
  const current = record?.digest === digest ? record : undefined;
  return JSON.stringify({ version: 1, package: `@executor.sh/${id}`, digest, releasedAt: waitsFrom(changedAt, current), follows: current?.follows ?? [], holds: Object.keys(current?.holds ?? {}) });
};

if (import.meta.main) {
  const feed = process.argv[2];
  const key = process.env.CATALOG_UPDATES_KEY;
  if (feed === undefined) throw new Error("Usage: CATALOG_UPDATES_KEY=<key> bun scripts/release/updates.ts <feed dir>");
  const changedAt = changes();
  const { apps } = JSON.parse(readFileSync(join(feed, "index.json"), "utf8")) as { apps: { id: string }[] };
  mkdirSync(join(feed, "updates"), { recursive: true });
  const files: Record<string, string> = {};
  let follow = 0;
  for (const { id } of apps) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(id)) throw new Error(`not an app id: ${JSON.stringify(id)}`);
    const text = updatesOf(id, changedAt.get(id) ?? Date.now());
    writeFileSync(join(feed, `updates/${id}.json`), text);
    files[id] = sha256(text);
    if ((JSON.parse(text) as { follows: string[] }).follows.length > 0) follow += 1;
  }
  if (key) writeFileSync(join(feed, "updates.json"), JSON.stringify(signList(files, key)));
  // The catalog still publishes, so new installs work. Without a list no installed app moves.
  else console.log("::warning::No signing key: there is no update list, so installed apps stay on their version");
  console.log(`${apps.length} apps, ${follow} with earlier versions that may move${key ? ", signed" : ""}`);
}
