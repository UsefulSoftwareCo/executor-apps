import assert from "node:assert/strict";
import { test } from "node:test";
import { locationsQuery } from "./locations.ts";

test("always sends a limit, so SerpApi never answers with its whole list", () => {
  assert.deepEqual(locationsQuery({ q: "Austin" }), { q: "Austin", limit: 10 });
  assert.deepEqual(locationsQuery({ q: "Austin Texas", limit: 3 }), { q: "Austin Texas", limit: 3 });
});

test("refuses a q with no text, which SerpApi reads as no q", () => {
  for (const q of ["", " ", "\t\n"]) assert.throws(() => locationsQuery({ q }), /^Error: q is blank\. Pass one or more words of a place name, such as Austin\.$/, JSON.stringify(q));
});
