// Keeps the key that signs the update list (scripts/release/sign.ts) to one step of one workflow. A
// GitHub environment opens to every workflow on main, so main must never take another one that names
// it. guard.yml runs this file as it is on main over the workflows a pull request brings, as data:
// a change cannot weaken the check that judges it.
// Usage: bun scripts/guard/workflows.ts <.github directory>
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

/** The part of Bun this uses; the repository has no types for it. */
declare const Bun: { readonly YAML: { parse(text: string): unknown } };

type Yaml = null | boolean | number | string | Yaml[] | { [key: string]: Yaml };

const environment = "catalog-updates";
const key = "CATALOG_UPDATES_KEY";
const signing = { file: "workflows/publish.yml", job: "publish", step: "Sign the update list" };
/** Secrets a workflow may name. Another needs a change here first, which main judges by the old list. */
const known = new Set(["GITHUB_TOKEN", "CATALOG_PUBLISH_TOKEN"]);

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

const problemsOf = (file: string, document: Yaml): string[] => {
  const found: string[] = [];
  const jobs = record(record(document).jobs);
  const isSigning = (job: string) => file === signing.file && job === signing.job;
  for (const [name, job] of Object.entries(jobs)) {
    const { environment: named, uses, secrets } = record(job);
    const target = typeof named === "object" && named !== null ? record(named).name : named;
    if (target !== undefined && target !== null && (typeof target !== "string" || target.includes("${{"))) found.push(`job ${name} takes its environment from an expression`);
    if (typeof target === "string" && target.trim().toLowerCase() === environment && !isSigning(name)) found.push(`job ${name} uses the signing environment`);
    // The jobs of another repository's workflow could name any environment of this one.
    if (typeof uses === "string" && !uses.startsWith("./.github/workflows/")) found.push(`job ${name} runs a workflow from elsewhere`);
    if (secrets === "inherit") found.push(`job ${name} passes on every secret`);
  }
  let signingStep = "";
  if (file === signing.file) {
    const steps = record(jobs[signing.job]).steps;
    const at = Array.isArray(steps) ? steps.findIndex((step) => record(step).name === signing.step) : -1;
    if (!Array.isArray(steps) || at < 0) found.push("the signing step is gone");
    else {
      signingStep = `.jobs.${signing.job}.steps[${at}].env.${key}`;
      const before = steps.slice(0, at).map((step) => String(record(step).uses ?? record(step).run ?? "").replace(/@[0-9a-f]{40}$/u, ""));
      if (JSON.stringify(before) !== JSON.stringify(["actions/checkout", "oven-sh/setup-bun", "actions/download-artifact"])) found.push("something else runs before the signing step");
      const step = record(steps[at]);
      if (JSON.stringify([Object.keys(step).sort(), step.run, record(step.env)]) !== JSON.stringify([["env", "name", "run"], "bun --no-install scripts/release/updates.ts feed", { [key]: `\${{ secrets.${key} }}` }])) found.push("the signing step does something else");
    }
  }
  for (const [text, at] of texts(document)) {
    const here = signingStep !== "" && (at === signingStep || at === `${signingStep} (name)`);
    if (text.toUpperCase().includes(key) && !here) found.push(`${at || "the file"} names the signing key`);
    if (text.toLowerCase().includes(environment) && !(file === signing.file && at === `.jobs.${signing.job}.environment`)) found.push(`${at || "the file"} names the signing environment`);
    for (const [, expression] of text.matchAll(/\$\{\{([\s\S]*?)\}\}/gu)) {
      for (const [, name] of expression!.matchAll(/\bsecrets\b\s*(\.\s*[A-Za-z_][A-Za-z0-9_]*)?/giu)) {
        const secret = name?.replace(/[.\s]/gu, "").toUpperCase();
        if (secret === undefined) found.push(`${at} reads secrets by an expression`);
        else if (!known.has(secret) && !(secret === key && here)) found.push(`${at} reads the secret ${secret}`);
      }
    }
  }
  return found;
};

/** Why the workflows and actions in a `.github` directory may not be on main. */
export const problems = (directory: string): string[] => {
  const files = existsSync(directory) ? (readdirSync(directory, { recursive: true }) as string[]).filter((name) => /\.ya?ml$/iu.test(name)).sort() : [];
  const found: string[] = [];
  for (const file of files) {
    const path = join(directory, file);
    if (!statSync(path).isFile()) continue;
    let document: Yaml;
    try {
      document = Bun.YAML.parse(readFileSync(path, "utf8")) as Yaml;
    } catch {
      found.push(`${file}: cannot be read`);
      continue;
    }
    // Several documents in one file parse to a list; GitHub reads only one of them.
    if (Array.isArray(document)) found.push(`${file}: holds more than one document`);
    found.push(...problemsOf(relative("", file), document).map((problem) => `${file}: ${problem}`));
  }
  if (!files.some((file) => file === signing.file)) found.push(`${basename(signing.file)} is gone`);
  return [...new Set(found)];
};

if (import.meta.main) {
  const directory = process.argv[2];
  if (directory === undefined) throw new Error("Usage: bun scripts/guard/workflows.ts <.github directory>");
  const found = problems(directory);
  for (const problem of found) console.error(problem);
  if (found.length > 0) process.exit(1);
  console.log("Only the signing step can reach the signing key.");
}
