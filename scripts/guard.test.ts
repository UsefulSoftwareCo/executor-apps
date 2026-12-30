import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { filesOf, problems } from "./guard/workflows.ts";

const ours = join(import.meta.dirname, "../.github");
const files = () => new Map((readdirSync(join(ours, "workflows")) as string[]).map((name) => [`workflows/${name}`, new Uint8Array(readFileSync(join(ours, "workflows", name)))]));
const changed = (file: string, edit: (text: string) => string) => {
  const all = files();
  const before = new TextDecoder().decode(all.get(`workflows/${file}`) ?? new Uint8Array());
  const after = edit(before);
  assert.notEqual(after, before, "the test changes nothing");
  return problems(all.set(`workflows/${file}`, new TextEncoder().encode(after)));
};
const workflow = (job: string) => `on: push\njobs:\n  steal:\n    runs-on: ubuntu-latest\n${job}\n`;
const step = "    steps:\n      - run: echo\n";

test("this repository's own workflows pass", () => assert.deepEqual(problems(files()), []));

const attempts: Record<string, () => string[]> = {
  "names the environment": () => changed("new.yml", () => workflow(`    environment: catalog-updates\n${step}`)),
  "names it in another way": () => changed("new.yml", () => workflow(`    environment:\n      name: "catalog\\u002dupdates"\n${step}`)),
  "builds its name": () => changed("new.yml", () => workflow("    environment: ${{ format('{0}-{1}', 'catalog', 'updates') }}\n" + step)),
  "reads every secret": () => changed("new.yml", () => workflow("    steps:\n      - run: echo '${{ toJSON(secrets) }}'\n")),
  "reads a secret by index": () => changed("new.yml", () => workflow("    steps:\n      - run: echo ${{ secrets[inputs.name] }}\n")),
  "passes secrets on": () => changed("new.yml", () => "on: push\njobs:\n  steal:\n    uses: ./.github/workflows/publish.yml\n    secrets: inherit\n"),
  "calls a workflow elsewhere": () => changed("new.yml", () => "on: push\njobs:\n  steal:\n    uses: someone/else/.github/workflows/x.yml@main\n"),
  "adds a step before signing": () => changed("publish.yml", (text) => text.replace("      # Before anything is installed", "      - run: bun install\n      # Before anything is installed")),
  "changes the signing step": () => changed("publish.yml", (text) => text.replace("updates.ts feed", "updates.ts feed; env")),
  "uses the key in another step": () => changed("publish.yml", (text) => text.replace("          CATALOG_BUCKET:", "          CATALOG_UPDATES_KEY: ${{ secrets.CATALOG_UPDATES_KEY }}\n          CATALOG_BUCKET:")),
  "reads the catalog's token elsewhere": () => changed("new.yml", () => workflow("    steps:\n      - run: echo\n        env:\n          TOKEN: ${{ secrets.CATALOG_PUBLISH_TOKEN }}\n")),
  "signs from another checkout": () => changed("publish.yml", (text) => text.replace("          # The update list says", "          repository: someone/else\n          # The update list says")),
  "signs in a container": () => changed("publish.yml", (text) => text.replace("    environment: catalog-updates\n", "    environment: catalog-updates\n    container: someone/runner\n")),
  "switches the guard off": () => changed("guard.yml", (text) => text.replace(/run: bun .*/u, "run: echo ok")),
  "cannot be read": () => changed("new.yml", () => "on: [push\njobs: {"),
};
const commitOf = (change: (directory: string) => void) => {
  const directory = mkdtempSync(join(tmpdir(), "guard-test-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", directory, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" });
  try {
    git("init", "-q");
    cpSync(ours, join(directory, ".github"), { recursive: true });
    change(directory);
    git("add", "-A");
    git("commit", "-qm", "test");
    const files = filesOf(git("rev-parse", "HEAD").trim(), directory);
    return typeof files === "string" ? [files] : problems(files);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};
const stealing = workflow(`    environment: catalog-updates\n${step}`);

test("the files are read from the commit", () => assert.deepEqual(commitOf(() => {}), []));
const commits: Record<string, (directory: string) => void> = {
  "a workflow Git attributes would hide": (directory) => {
    writeFileSync(join(directory, ".github/workflows/new.yml"), stealing);
    writeFileSync(join(directory, ".gitattributes"), ".github/workflows/new.yml export-ignore\n");
  },
  "a symbolic link": (directory) => symlinkSync("../../elsewhere.yml", join(directory, ".github/workflows/new.yml")),
  "a folder in the place of the publish workflow": (directory) => {
    rmSync(join(directory, ".github/workflows/publish.yml"));
    mkdirSync(join(directory, ".github/workflows/publish.yml"));
    writeFileSync(join(directory, ".github/workflows/publish.yml/new.yml"), "on: push\njobs: {}\n");
  },
  "too many files": (directory) => {
    for (let at = 0; at < 201; at += 1) writeFileSync(join(directory, `.github/${at}.md`), `${at}`);
  },
  "too much text": (directory) => writeFileSync(join(directory, ".github/large.md"), "x".repeat(2_100_000)),
};
for (const [name, change] of Object.entries(commits)) test(`${name} is refused`, () => assert.notDeepEqual(commitOf(change), []));

for (const [name, attempt] of Object.entries(attempts)) test(`a workflow that ${name} is refused`, () => assert.notDeepEqual(attempt(), []));
