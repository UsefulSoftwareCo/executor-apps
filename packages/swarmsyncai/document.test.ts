// What the package makes of a small copy of the vendor's document, as the vendor may change it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openapiToolNames } from "apps/openapi";
import { adjustDocument } from "./document.ts";
import { options } from "./openapi.ts";

const responses = { 200: { description: "ok", content: { "application/json": { schema: { type: "object" } } } } };
const tools = async (paths: object, rest: object = {}) => {
  const document = adjustDocument({ openapi: "3.1.0", info: { title: "t", version: "1" }, servers: [{ url: options.allowedOrigin }], paths, ...rest });
  const found = await openapiToolNames({ ...options, fetch: (async () => Response.json(document)) as unknown as typeof fetch });
  return found.tools.map(({ method, path }) => `${method} ${path}`);
};

test("a public operation goes without the credential, and one the vendor removed does not matter", async () => {
  const paths = { "/health": { get: { responses } }, "/.well-known/new.json": { get: { responses } }, "/users/me": { get: { responses } } };
  const adjusted = adjustDocument({ paths: structuredClone(paths) }) as { paths: Record<string, { get: { security?: unknown } }> };
  assert.deepEqual(adjusted.paths["/health"]!.get.security, []);
  assert.deepEqual(adjusted.paths["/.well-known/new.json"]!.get.security, []);
  assert.equal(adjusted.paths["/users/me"]!.get.security, undefined);
  assert.equal((await tools(paths)).length, 3);
});
