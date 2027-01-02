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

test("no operation asks for the key, also new ones, and the docs redirect stays out", async () => {
  const key = { name: "xi-api-key", in: "header", required: false, schema: { type: "string" } };
  const search = { name: "search", in: "query", required: false, schema: { type: "string" } };
  const document = {
    paths: {
      "/docs": { get: { responses } },
      "/v1/new": { get: { parameters: [key, search], responses }, post: { parameters: [{ $ref: "#/components/parameters/key" }], responses } },
      "/v1/shared": { parameters: [{ ...key, name: "Xi-Api-Key" }], get: { responses } },
    },
    components: { parameters: { key } },
  };
  const adjusted = adjustDocument(structuredClone(document)) as { paths: Record<string, Record<string, { parameters?: unknown }>> };
  assert.equal(/xi-api-key/iu.test(JSON.stringify(adjusted.paths)), false);
  assert.deepEqual(adjusted.paths["/v1/new"]!.get!.parameters, [search]);
  assert.deepEqual(await tools(document.paths, { components: document.components }), ["GET /v1/new", "POST /v1/new", "GET /v1/shared"]);
});

test("the key goes from what is only referenced too, and a reference that leads nowhere is refused", () => {
  const key = { name: "Xi-Api-Key", in: "header", schema: { type: "string" } };
  const document = {
    paths: { "/v1/item": { $ref: "#/components/pathItems/item", post: { parameters: [key], responses } }, "/v1/other": { get: { parameters: [{ $ref: "#/x-shared/the~1key" }], responses } } },
    components: { pathItems: { item: { parameters: [key], get: { parameters: [key], responses } } } },
    "x-shared": { "the/key": key },
  };
  const adjusted = adjustDocument(structuredClone(document)) as typeof document;
  assert.deepEqual(adjusted.components.pathItems.item, { parameters: [], get: { parameters: [], responses } });
  assert.deepEqual(adjusted.paths["/v1/other"].get.parameters, []);
  assert.deepEqual(adjusted.paths["/v1/item"].post.parameters, []);
  for (const index of ["0", "%30"]) {
    const place = { paths: { "/v1/item": { get: { parameters: [key, { $ref: `#/paths/~1v1~1item/get/parameters/${index}` }], responses } } } };
    assert.throws(() => adjustDocument(place), /place in a parameter list/u);
  }
  const broken = { paths: { "/v1/item": { get: { parameters: [{ $ref: "https://elsewhere.example/key.json" }], responses } } } };
  assert.throws(() => adjustDocument(broken), /does not hold/u);
});

test("a description that cannot be adjusted gives no tools", async () => {
  const load = documentFetch((async () => new Response("openapi: 3.1.0\npaths: {}\n")) as unknown as typeof fetch);
  await assert.rejects(load("https://service.example/openapi.json"), /not JSON/u);
});
