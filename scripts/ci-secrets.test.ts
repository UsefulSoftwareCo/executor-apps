// The key that signs the update list (release/sign.ts) belongs to one job. A GitHub environment opens
// to every workflow on main, so this holds the others off; main takes no change that fails it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const directory = join(import.meta.dirname, "../.github/workflows");

test("only the signing step of the publish workflow can reach the signing key", () => {
  for (const file of readdirSync(directory)) {
    const text = readFileSync(join(directory, file), "utf8");
    const uses = text.split("\n").filter((line) => /catalog-updates|CATALOG_UPDATES_KEY|secrets\s*:\s*inherit|toJSON\(\s*secrets/iu.test(line)).map((line) => line.trim());
    assert.deepEqual(uses, file === "publish.yml" ? ["environment: catalog-updates", "CATALOG_UPDATES_KEY: ${{ secrets.CATALOG_UPDATES_KEY }}"] : [], file);
    // An environment or a secret named by an expression could be this one.
    assert.doesNotMatch(text, /environment:\s*(\n\s*name:\s*)?\$\{\{|secrets\[/u, file);
  }
});

test("a package's code never runs in the job that holds the key", () => {
  const publish = readFileSync(join(directory, "publish.yml"), "utf8").split(/^ {2}publish:$/mu)[1] ?? "";
  const steps = publish.split(/^ {6}- /mu);
  const sign = steps.findIndex((step) => step.includes("CATALOG_UPDATES_KEY"));
  assert.ok(sign > 0);
  assert.deepEqual(steps.slice(0, sign + 1).filter((step) => /bun install|feed\.ts/u.test(step)), []);
  assert.match(steps[sign]!, /run: bun --no-install scripts\/release\/updates\.ts feed/u);
});
