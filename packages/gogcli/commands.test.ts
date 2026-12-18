// Checks the generated command table against gog's read-only profile, as TDD D3 counts it.
// Run with `bun test packages/gogcli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "./commands.ts";

const byPath = new Map(commands.map((command) => [command.path, command]));

test("gog v0.49.0 has 637 leaf commands, and its readonly profile allows 120 of them", () => {
  const leafCommandsAtV0490 = 637;
  const readsAtV0490 = 120;
  assert.equal(commands.length, leafCommandsAtV0490);
  assert.equal(commands.filter((command) => command.read).length, readsAtV0490);
});

test("read-sounding commands that change something are writes", () => {
  const changesSomething = [
    { path: "gmail.settings.sendas.verify", changes: "sends an email" },
    { path: "gmail.settings.watch.pull", changes: "acknowledges Pub/Sub messages" },
    { path: "drive.changes.watch", changes: "opens a push channel" },
    { path: "drive.changes.poll", changes: "writes a state file" },
    { path: "docs.comments.poll", changes: "writes a state file and runs hooks" },
    { path: "docs.comments.resolve", changes: "resolves a comment" },
    { path: "drive.comments.resolve", changes: "resolves a comment" },
    { path: "slides.table.column.size", changes: "resizes a table" },
    { path: "slides.table.row.size", changes: "resizes a table" },
    { path: "appscript.run", changes: "runs script code" },
    { path: "backup.status", changes: "runs git pull" },
    { path: "backup.verify", changes: "runs git pull" },
    { path: "backup.cat", changes: "runs git pull" },
    { path: "backup.export", changes: "runs git pull" },
    { path: "api.describe", changes: "writes the Discovery cache" },
    { path: "auth.tokens.export", changes: "writes a refresh token to a file" },
  ];
  for (const { path, changes } of changesSomething) {
    assert.equal(byPath.get(path)?.read, false, `${path} ${changes}, so it must be a write`);
  }
});

test("Gmail search and read commands are reads", () => {
  for (const path of ["gmail.search", "gmail.messages.search", "gmail.get", "gmail.thread.get"]) {
    assert.equal(byPath.get(path)?.read, true, path);
  }
});
