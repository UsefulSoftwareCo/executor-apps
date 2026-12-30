// Keeps the key that signs the update list (scripts/release/sign.ts) to one step of one workflow. A
// GitHub environment opens to every workflow on main, so main must never take another one that names
// it. guard.yml runs this file as it is on main over the workflows a pull request brings, as data:
// a change cannot weaken the check that judges it.
// Usage: bun scripts/guard/workflows.ts <commit>
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

/** The part of Bun this uses; the repository has no types for it. */
declare const Bun: { readonly YAML: { parse(text: string): unknown } };

type Yaml = null | boolean | number | string | Yaml[] | { [key: string]: Yaml };

const environment = "catalog-updates";
const key = "CATALOG_UPDATES_KEY";
/**
 * The publish workflow holds the key and the token that writes the catalog, and the guard is this
 * check, so main takes both only as they stand here: SHA-256 of the file. To change one, first add
 * its new hash here in a pull request of its own, then change the file, then remove the old hash.
 */
const agreed: Readonly<Record<string, ReadonlyArray<string>>> = {
  "workflows/publish.yml": [
    "39d502d146d8d9ee106197fbccef8f46e5a053c18f5d9735006bf121422b8183",
    // The same file, reading the catalog's token as CATALOG_WRITE_TOKEN from the environment.
    "0105947aca15ebcb3cf9ca7cf465f66c8f2856d47a12346a870d7a87967e37c5",
  ],
  "workflows/guard.yml": ["f5291b5bd35db53a4d8782fb898d6aedf389b1b06c856a20b8554c15492b2e09"],
};

const record = (value: Yaml | undefined): { [key: string]: Yaml } =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Every text in a document, keys included, with where it stands. */
function* texts(value: Yaml, at = ""): Generator<readonly [string, string]> {
  if (typeof value === "string") yield [value, at];
  else if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* texts(item, `${at}[${index}]`);
  else if (value !== null && typeof value === "object")
    for (const [name, item] of Object.entries(value)) {
      yield [name, `${at}.${name} (name)`];
      yield* texts(item, `${at}.${name}`);
    }
}

const problemsOf = (document: Yaml): string[] => {
  const found: string[] = [];
  for (const [name, job] of Object.entries(record(record(document).jobs))) {
    const { environment: named, uses, secrets } = record(job);
    const target = typeof named === "object" && named !== null ? record(named).name : named;
    if (target !== undefined && target !== null && (typeof target !== "string" || target.includes("${{"))) found.push(`job ${name} takes its environment from an expression`);
    // The jobs of another repository's workflow could name any environment of this one.
    if (typeof uses === "string" && !uses.startsWith("./.github/workflows/")) found.push(`job ${name} runs a workflow from elsewhere`);
    if (secrets === "inherit") found.push(`job ${name} passes on every secret`);
  }
  for (const [text, at] of texts(document)) {
    if (text.toUpperCase().includes(key)) found.push(`${at || "the file"} names the signing key`);
    if (text.toLowerCase().includes(environment)) found.push(`${at || "the file"} names the signing environment`);
    for (const [, expression] of text.matchAll(/\$\{\{([\s\S]*?)\}\}/gu))
      for (const [, name] of expression!.matchAll(/\bsecrets\b\s*(\.\s*[A-Za-z_][A-Za-z0-9_]*)?/giu)) {
        const secret = name?.replace(/[.\s]/gu, "").toUpperCase();
        if (secret === undefined) found.push(`${at} reads secrets by an expression`);
        else if (secret !== "GITHUB_TOKEN") found.push(`${at} reads the secret ${secret}`);
      }
  }
  return found;
};

/** Why the workflows and actions in a `.github` directory, by path in it, may not be on main. */
export const problems = (files: ReadonlyMap<string, Uint8Array>): string[] => {
  const found: string[] = [];
  for (const [file, content] of files) {
    if (agreed[file] !== undefined) {
      const hash = createHash("sha256").update(content).digest("hex");
      if (!agreed[file].includes(hash)) found.push(`${file}: is not the file main agreed to (its hash is ${hash})`);
      continue;
    }
    if (!/\.ya?ml$/iu.test(file)) continue;
    let document: Yaml;
    try {
      document = Bun.YAML.parse(new TextDecoder("utf-8", { fatal: true }).decode(content)) as Yaml;
    } catch {
      found.push(`${file}: cannot be read`);
      continue;
    }
    // Several documents in one file parse to a list; GitHub reads only one of them.
    if (Array.isArray(document)) found.push(`${file}: holds more than one document`);
    found.push(...problemsOf(document).map((problem) => `${file}: ${problem}`));
  }
  for (const file of Object.keys(agreed)) if (!files.has(file)) found.push(`${file} is gone`);
  return [...new Set(found)];
};

const mostFiles = 200;
const mostBytes = 2_000_000;
/** The `.github` directory of a commit as Git stores it, whatever its attributes say, or why not. */
export const filesOf = (commit: string, root = "."): ReadonlyMap<string, Uint8Array> | string => {
  if (!/^[0-9a-f]{40}$/u.test(commit)) return "not a commit";
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { maxBuffer: 64 * 1024 * 1024 });
  const entries = git("ls-tree", "-r", "-z", "-l", "--full-tree", commit, "--", ".github").toString("utf8").split("\0").filter(Boolean);
  if (entries.length > mostFiles) return `.github holds more than ${mostFiles} files`;
  const files = new Map<string, Uint8Array>();
  let bytes = 0;
  for (const entry of entries) {
    const [, mode, object, size, path] = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t\.github\/([\s\S]+)$/u.exec(entry) ?? [];
    if (object === undefined || path === undefined || (mode !== "100644" && mode !== "100755")) return `.github holds something other than plain files: ${JSON.stringify(entry.slice(0, 200))}`;
    bytes += Number(size);
    if (!(bytes <= mostBytes)) return `.github holds more than ${mostBytes} bytes`;
    files.set(path, git("cat-file", "blob", object));
  }
  return files;
};

if (import.meta.main) {
  const files = filesOf(process.argv[2] ?? "");
  const found = typeof files === "string" ? [files] : problems(files);
  for (const problem of found) console.error(problem);
  if (found.length > 0) process.exit(1);
  console.log("Only the publish workflow main agreed to can reach the signing key and the catalog's token.");
}
