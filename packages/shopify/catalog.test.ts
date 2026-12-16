import assert from "node:assert/strict";
import { test } from "node:test";
import { callCatalog } from "./catalog.ts";

const sampleProfile = "https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/valid-with-capabilities.json";

// A fetch that records the request and answers with the given status, body and content type.
const respond = (status: number, body: string, contentType = "application/json") => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { "content-type": contentType } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
};

const call = (fetch: typeof globalThis.fetch, token?: string) =>
  callCatalog(fetch, new AbortController().signal, "search_catalog", { query: "mug" }, token);

test("an anonymous call sends the agent profile beside the catalog and no Authorization header", async () => {
  const { fetch, calls } = respond(200, '{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"products":[]}}}');

  const result = await call(fetch);

  assert.deepEqual(result, { products: [] });
  assert.equal(calls[0].url, "https://catalog.shopify.com/api/ucp/mcp");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.authorization, undefined);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)).params, {
    name: "search_catalog",
    arguments: { meta: { "ucp-agent": { profile: sampleProfile } }, catalog: { query: "mug" } },
  });
});

test("reads the result from a server-sent events body", async () => {
  const { fetch } = respond(
    200,
    'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"products":[{"id":"gid://shopify/p/1"}]}}}\n\n',
    "text/event-stream",
  );

  assert.deepEqual(await call(fetch), { products: [{ id: "gid://shopify/p/1" }] });
});

test("a 429 is a rate limit", async () => {
  const { fetch } = respond(429, '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Rate limit exceeded"}}');

  await assert.rejects(call(fetch), { reason: "rate_limited", status: 429 });
});

test("a 422 JSON-RPC error is rejected with Shopify's message", async () => {
  const { fetch } = respond(
    422,
    '{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"UCP discovery failed","data":{"code":"invalid_profile_url"}}}',
  );

  await assert.rejects(call(fetch), {
    reason: "rejected",
    status: 422,
    upstream: { code: -32001, message: "UCP discovery failed" },
  });
});

test("an isError result is rejected with the tool's text", async () => {
  const { fetch } = respond(
    200,
    '{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"Invalid arguments: missing query"}]}}',
  );

  await assert.rejects(call(fetch), {
    reason: "rejected",
    upstream: { code: "tool_error", message: "Invalid arguments: missing query" },
  });
});

test("a call with a token sends it as a bearer token", async () => {
  const { fetch, calls } = respond(200, '{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"products":[]}}}');

  await call(fetch, "catalog-token");

  assert.equal((calls[0].init.headers as Record<string, string>).authorization, "Bearer catalog-token");
});
