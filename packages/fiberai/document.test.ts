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

const key = { type: "string", description: "Your Fiber API key" };
test("no operation asks for the API key, also a new one", async () => {
  const body = (schema: object) => ({ responses, requestBody: { required: true, content: { "application/json": { schema } } } });
  const withKey = { type: "object", properties: { apiKey: key, name: { type: "string" } }, required: ["apiKey", "name"] };
  const paths = {
    "/v1/new-read": {
      get: {
        responses,
        parameters: [
          { name: "apiKey", in: "query", required: true, schema: key },
          { name: "listId", in: "query", schema: { type: "string" } },
        ],
      },
    },
    "/v1/new-write": { post: body(structuredClone(withKey)) },
    "/v1/new-choice": { post: body({ oneOf: [structuredClone(withKey)] }) },
  };
  assert.doesNotMatch(JSON.stringify(adjustDocument({ paths: structuredClone(paths) })), /"apiKey"/u);
  const adjusted = adjustDocument({ paths: structuredClone(paths) }) as any;
  assert.deepEqual(adjusted.paths["/v1/new-read"].get.parameters.map((parameter: { name: string }) => parameter.name), ["listId"]);
  assert.deepEqual(adjusted.paths["/v1/new-write"].post.requestBody.content["application/json"].schema.required, ["name"]);
  assert.deepEqual(await tools(paths), ["GET /v1/new-read", "POST /v1/new-write", "POST /v1/new-choice"]);
});

test("a description that cannot be adjusted gives no tools", async () => {
  const load = documentFetch((async () => new Response("openapi: 3.1.0\npaths: {}\n")) as unknown as typeof fetch);
  await assert.rejects(load("https://service.example/openapi.json"), /not JSON/u);
});
