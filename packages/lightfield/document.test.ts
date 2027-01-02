// Lightfield's overlapping field lists must accept what fits both.
import assert from "node:assert/strict";
import { test } from "node:test";
import { adjustDocument } from "./document.ts";

test("alternatives may overlap, and a field named oneOf stays", () => {
  const fields = { oneOf: [{ type: "object", properties: { $name: { type: "string" } } }, { type: "object", additionalProperties: {} }] };
  assert.deepEqual(adjustDocument({ fields, properties: { oneOf: { type: "string" } } }), { fields: { anyOf: fields.oneOf }, properties: { oneOf: { type: "string" } } });
});
