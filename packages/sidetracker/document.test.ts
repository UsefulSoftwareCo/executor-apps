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

test("inbound webhook receivers stay out, also new ones", async () => {
  const operation = { responses };
  const paths = {
    "/api/sessions": { get: operation },

    "/api/integrations/new/webhook/{webhook_secret}/": {
      post: { ...operation, parameters: [{ name: "webhook_secret", in: "path", required: true, schema: { type: "string" } }] },
    },
  };
  assert.deepEqual(await tools(paths), ["GET /api/sessions"]);
});
