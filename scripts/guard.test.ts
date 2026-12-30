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

