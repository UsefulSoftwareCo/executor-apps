// What the package makes of a small copy of Mistral's YAML document, as the vendor may change it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openapiToolNames } from "apps/openapi";
import { adjustDocument } from "./document.ts";
import { options } from "./openapi.ts";

const answer = (...types: string[]) => `      responses:
        '200':
          description: ok
          content:
${types.map((type) => `            ${type}:\n              schema:\n                type: object`).join("\n")}`;
const json = "application/json";
const stream = "text/event-stream";
const operation = (method: string, body: string) => `    ${method}:\n      security:\n      - ApiKey: []\n${body}`;
const path = (key: string, method: string, body: string) => `  ${key}:\n${operation(method, body)}`;
const tools = async (...paths: string[]) => {
  const text = ["openapi: 3.1.0", "info:", "  title: t", "  version: '1'", "servers:", "- url: https://api.mistral.ai", "paths:", ...paths, "components:", "  schemas: {}", ""].join("\n");
  const found = await openapiToolNames({ ...options, fetch: (async () => new Response(adjustDocument(text))) as unknown as typeof fetch });
  // The two connector addresses that openapi.ts adds are always there.
  return found.tools.map((tool) => `${tool.method} ${tool.path}`).filter((name) => !name.includes("{connector_id"));
};

test("an operation that can also stream keeps its plain answer", async () => {
  assert.deepEqual(await tools(path("/v1/chat", "post", answer(json, stream)), path("/v1/new", "post", answer(stream, json))), ["POST /v1/chat", "POST /v1/new"]);
});

test("of the operations that only stream, those that were tools stay and no other becomes one", async () => {
  const kept = path("/v1/workflows/events/stream", "get", answer(stream));
  assert.deepEqual(await tools(kept, path("/v1/new/stream", "get", answer(stream)), path("/v1/chat", "post", answer(json))), ["GET /v1/workflows/events/stream", "POST /v1/chat"]);
});

test("marked addresses load without the mark, and pure streams stay out", async () => {
  const found = await tools(
    path("/v1/conversations", "post", answer(json)),
    path("/v1/conversations#stream", "post", answer(stream)),
    path("/v1/connectors/list#idOrName", "get", answer(json)),
  );
  assert.deepEqual(found, ["POST /v1/conversations", "GET /v1/connectors/list"]);
});

test("a marked address that is also there without the mark does not break the document", async () => {
  assert.deepEqual(await tools(path("/v1/models", "get", answer(json)), path("/v1/models#id", "get", answer(json))), ["GET /v1/models"]);
});
