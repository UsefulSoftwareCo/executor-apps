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

test("payment and sign-up routes stay out, also new ones", async () => {
  const operation = { responses, security: [{ BearerAuth: [] }] };
  const paths = {
    "/v1/capabilities": { get: operation },
    "/x402/v2/new-check": { post: operation },
    "/v1/signup": { post: operation },
  };
  assert.deepEqual(await tools(paths), ["GET /v1/capabilities"]);
});
