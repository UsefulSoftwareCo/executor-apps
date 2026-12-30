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

