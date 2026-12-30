// Keeps the key that signs the update list (scripts/release/sign.ts) to one step of one workflow. A
// GitHub environment opens to every workflow on main, so main must never take another one that names
// it. guard.yml runs this file as it is on main over the workflows a pull request brings, as data:
// a change cannot weaken the check that judges it.
// Usage: bun scripts/guard/workflows.ts <.github directory>
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The part of Bun this uses; the repository has no types for it. */
declare const Bun: { readonly YAML: { parse(text: string): unknown } };

type Yaml = null | boolean | number | string | Yaml[] | { [key: string]: Yaml };

const environment = "catalog-updates";
const key = "CATALOG_UPDATES_KEY";
/**
 * The publish workflow holds the key and the token that writes the catalog, so main takes it only as
 * it stands here: SHA-256 of the file. To change it, first add the new hash here in a pull request of
 * its own, then change the file, then remove the old hash.
 */
const publishing = "workflows/publish.yml";
const agreed = new Set(["159055d66987d736cd48d0ecec4512d59ac269d125ce9fd3fc315d7c4bf1875d"]);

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

/** Why the workflows and actions in a `.github` directory may not be on main. */
export const problems = (directory: string): string[] => {
  if (directory !== "") return [];
  const files = existsSync(directory) ? (readdirSync(directory, { recursive: true }) as string[]).filter((name) => /\.ya?ml$/iu.test(name)).sort() : [];
  const found: string[] = [];
  for (const file of files) {
    const path = join(directory, file);
    if (!statSync(path).isFile()) continue;
    if (file === publishing) {
      const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
      if (!agreed.has(hash)) found.push(`${file}: is not the publish workflow main agreed to (its hash is ${hash})`);
      continue;
    }
    let document: Yaml;
    try {
      document = Bun.YAML.parse(readFileSync(path, "utf8")) as Yaml;
    } catch {
      found.push(`${file}: cannot be read`);
      continue;
    }
    // Several documents in one file parse to a list; GitHub reads only one of them.
    if (Array.isArray(document)) found.push(`${file}: holds more than one document`);
    found.push(...problemsOf(document).map((problem) => `${file}: ${problem}`));
  }
  if (!files.some((file) => file === publishing && statSync(join(directory, file)).isFile())) found.push(`${publishing} is gone`);
  return [...new Set(found)];
};

if (import.meta.main) {
  const directory = process.argv[2];
  if (directory === undefined) throw new Error("Usage: bun scripts/guard/workflows.ts <.github directory>");
  const found = problems(directory);
  for (const problem of found) console.error(problem);
  if (found.length > 0) process.exit(1);
  console.log("Only the publish workflow main agreed to can reach the signing key and the catalog's token.");
}
