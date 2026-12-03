import assert from "node:assert/strict";
import { test } from "node:test";
import { engines } from "./engines.ts";

// The tools index.ts writes out by hand, next to the one it makes for each row of the table.
const otherTools = ["search", "extract", "engines", "account", "locations", "searchArchive"];

const camelCase = (id: string) => id.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
const repeated = (values: string[]) => values.filter((value, at) => values.indexOf(value) !== at);

test("an engine has one row", () => {
  const ids = engines.map(([engine]) => engine);
  assert.deepEqual(repeated(ids), []);
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9_]*$/);
});

test("a tool is named after its engine, in camelCase", () => {
  for (const [engine, name] of engines) assert.equal(name, camelCase(engine));
});

test("no two tools share a name", () => {
  // A row named like another tool would replace it, or be replaced by it, without any error.
  const names = engines.map(([, name]) => name);
  assert.deepEqual(repeated(names), []);
  assert.deepEqual(names.filter((name) => otherTools.includes(name)), []);
});

test("the main query parameter is a parameter name, or null", () => {
  for (const [engine, , key] of engines) {
    // eBay's is _nkw.
    if (key !== null) assert.match(key, /^[a-z_][a-z0-9_]*$/, engine);
  }
});

test("every row has a description", () => {
  for (const [engine, , , description] of engines) {
    assert.notEqual(description, "", engine);
    assert.equal(description, description.trim(), engine);
  }
});
