// What the package makes of a small copy of the vendor's document, as the vendor may change it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openapiToolNames } from "apps/openapi";
import { adjustDocument, documentFetch } from "./document.ts";
import { options } from "./openapi.ts";

const responses = { 200: { description: "ok", content: { "application/json": { schema: { type: "object" } } } } };
const tools = async (paths: object, rest: object = {}) => {
  const document = adjustDocument({ openapi: "3.1.0", info: { title: "t", version: "1" }, servers: [{ url: options.allowedOrigin }], paths, ...rest });
  const found = await openapiToolNames({ ...options, fetch: (async () => Response.json(document)) as unknown as typeof fetch });
  return found.tools.map(({ method, path }) => `${method} ${path}`);
};

test("the website's pages and event streams stay out, also new ones", async () => {
  const operation = { responses, security: [{ ApiKeyBearer: [] }] };
  const paths = {
    "/v1/sports": { get: operation },
    "/api/agent/credits": { get: operation },
    "/admin/new-page": { get: operation },
    "/register/new-step": { post: operation },
    "/v1/events/stream": { get: operation },
  };
  assert.deepEqual(await tools(paths), ["GET /v1/sports","GET /api/agent/credits"]);
});

test("a description that cannot be adjusted gives no tools", async () => {
  const load = documentFetch((async () => new Response("openapi: 3.1.0\npaths: {}\n")) as unknown as typeof fetch);
  await assert.rejects(load("https://service.example/openapi.json"), /not JSON/u);
});
