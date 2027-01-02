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

test("an operation signs in with Basic alone, also a new one", async () => {
  const operation = { responses, security: [{ BearerSecurity: [], UserSecurity: [], OauthSecurity: [] }] };
  const paths = { "/api/v2/new": { get: operation } };
  const adjusted = adjustDocument({ paths: structuredClone(paths) }) as { paths: Record<string, { get: { security: unknown } }> };
  assert.deepEqual(adjusted.paths["/api/v2/new"]!.get.security, [{ UserSecurity: [] }]);
  assert.deepEqual(await tools(paths), ["GET /api/v2/new"]);
});
