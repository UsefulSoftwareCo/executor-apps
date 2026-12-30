import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { problems } from "./guard/workflows.ts";

const ours = join(import.meta.dirname, "../.github");
const changed = (file: string, edit: (text: string) => string) => {
  const directory = mkdtempSync(join(tmpdir(), "guard-test-"));
  try {
    cpSync(ours, directory, { recursive: true });
    const path = join(directory, "workflows", file);
    let before = "";
    try {
      before = readFileSync(path, "utf8");
    } catch {}
    const after = edit(before);
    assert.notEqual(after, before, "the test changes nothing");
    writeFileSync(path, after);
    return problems(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};
const workflow = (job: string) => `on: push\njobs:\n  steal:\n    runs-on: ubuntu-latest\n${job}\n`;
const step = "    steps:\n      - run: echo\n";

test("this repository's own workflows pass", () => assert.deepEqual(problems(ours), []));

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
  "cannot be read": () => changed("new.yml", () => "on: [push\njobs: {"),
};
test("a folder in the place of the publish workflow is refused", () => {
  const directory = mkdtempSync(join(tmpdir(), "guard-test-"));
  try {
    mkdirSync(join(directory, "workflows/publish.yml"), { recursive: true });
    assert.notDeepEqual(problems(directory), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [name, attempt] of Object.entries(attempts)) test(`a workflow that ${name} is refused`, () => assert.notDeepEqual(attempt(), []));
