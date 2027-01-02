// What each sign-in method sends. The description is a small copy of the vendor's: one required `key` per operation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppHandler, hostContext, isolatedCacheSession } from "apps/host";
import app from "./index.ts";

const description = {
  openapi: "3.0.0",
  info: { title: "t", version: "1" },
  servers: [{ url: "https://api.addressfinder.io" }],
  paths: {
    "/api/search": {
      get: {
        operationId: "search",
        parameters: ["key", "q"].map((name) => ({ name, in: "query", required: true, schema: { type: "string" } })),
        responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
  components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
};
const handle = createAppHandler(app);
/** Nothing is ever cached, so each call loads the description. */
const { cache } = isolatedCacheSession(async (input) => {
  const command = input as { operation: string; keys?: unknown[]; reads?: unknown[] };
  const answers: Record<string, () => unknown> = {
    read: () => command.keys!.map(() => null),
    acquire: () => ({ entry: null, lease: "lease", reads: (command.reads ?? []).map(() => null) }),
    claim: () => "lease",
    publish: () => true,
  };
  return { ok: true, value: answers[command.operation]?.() ?? null };
});
const ask = async (body: unknown, accounts: object): Promise<any> =>
  (await handle(new Request("https://app.invalid", { method: "POST", body: JSON.stringify(body) }), { ...hostContext(accounts as never), cache })).json();

const sent = async (method: string, fields: object) => {
  const requests: Request[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname !== "api.addressfinder.io") return Response.json(description);
    requests.push(request);
    return Response.json({});
  }) as typeof fetch;
  try {
    const { value } = await ask({ operation: "requirements" }, { app: {} });
    const account = { id: "acc_test", provider: value.accounts.user.addressfinder.definition, method, generation: 1, fields };
    const accounts = { app: {}, user: { addressfinder: [account] } };
    const listed = await ask({ operation: "inspect" }, accounts);
    assert.equal(listed.ok, true, JSON.stringify(listed.error));
    const tool = listed.value.tools[0].name;
    const result = await ask({ operation: "call", tool, input: { accountId: "acc_test", input: { query: { q: "sydney" } } } }, accounts);
    assert.equal(result.ok, true, JSON.stringify(result.error));
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(requests.length, 1);
  return [new URL(requests[0]!.url).search, requests[0]!.headers.get("authorization")];
};

test("a key and secret go together, and OAuth sends its token without a key", async () => {
  assert.deepEqual(await sent("apiKey", { key: "the-key", secret: "the-secret" }), ["?key=the-key&q=sydney", "the-secret"]);
  assert.deepEqual(await sent("oauth", { access_token: "the-token" }), ["?q=sydney", "Bearer the-token"]);
});
