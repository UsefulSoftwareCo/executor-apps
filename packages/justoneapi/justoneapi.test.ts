// The whole app against a small copy of the vendor's document and a stand-in for its API.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppHandler, hostContext, type HostContext } from "apps/host";
import { Effect } from "effect";
import app from "./index.ts";
import { options } from "./openapi.ts";

const token = { name: "token", in: "query", required: true, schema: { type: "string" } };
const ok = { 200: { description: "ok", content: { "application/json": { schema: { type: "object" } } } } };
const search = (topic: string) => ({
  [`/api/${topic}/find/v1`]: {
    get: {
      tags: ["Search"], responses: ok,
      parameters: [token, { name: "keyword", in: "query", required: true, schema: { type: "string" } }],
    },
  },
});
const articles = {
  "/api/articles/v1": {
    post: {
      tags: ["Articles"], responses: ok,
      requestBody: {
        required: true,
        content: {
          "application/x-www-form-urlencoded": {
            schema: {
              type: "object",
              properties: { token: { type: "string" }, wxid: { type: "string" } },
              required: ["token", "wxid"],
            },
          },
        },
      },
    },
  },
};

/** The host's cache, in memory: every load is claimed, and nothing expires. */
function memoryCache(): NonNullable<HostContext["cache"]> {
  const entries = new Map<string, any>();
  const read = (key: string) => entries.get(key) ?? null;
  return {
    transport: (command) =>
      Effect.sync(() => {
        if (command.operation === "read") return command.keys.map(read);
        if (command.operation === "acquire")
          return { entry: read(command.key), lease: "lease", reads: (command.reads ?? []).map(read) };
        if (command.operation === "publish") entries.set(command.key, command.entry);
        if (command.operation === "write") for (const { key, entry } of command.entries) entries.set(key, entry);
        return true;
      }),
    background: () => Effect.void,
  };
}

/** What the app lists and what one call sends, when the vendor serves `answer` as its document. */
async function run(answer: () => Response, tool: string, input: unknown) {
  const handler = createAppHandler(app);
  const cache = memoryCache();
  const request = { tool, input: { accountId: "acc_test", input } };
  const ask = async (command: unknown, accounts: Parameters<typeof hostContext>[0]) =>
    (await handler(
      new Request("https://app.invalid", { method: "POST", body: JSON.stringify(command) }),
      { ...hostContext(accounts, request), cache },
    )).json() as Promise<any>;
  const requirements = await ask({ operation: "requirements" }, { app: {}, user: {} });
  const account = {
    id: "acc_test",
    provider: requirements.value.accounts.user.justOneApi.definition,
    method: "apiKey",
    fields: { token: "account-token" },
  };
  const real = globalThis.fetch;
  const sent: Request[] = [];
  globalThis.fetch = async (target, init) => {
    const outgoing = new Request(target, init);
    if (outgoing.url === options.source.url)
      return answer();
    sent.push(outgoing);
    return Response.json({ code: 0 });
  };
  try {
    const accounts = { app: {}, user: { justOneApi: [account] } } as never;
    const listed = await ask({ operation: "inspect", detail: "summary" }, accounts);
    const body = await ask({ operation: "call", ...request }, accounts);
    return { listed, names: listed.value?.tools.map((entry: { name: string }) => entry.name), body, sent };
  } finally {
    globalThis.fetch = real;
  }
}

const document = (paths: object) =>
  Response.json({ openapi: "3.1.0", info: { title: "t", version: "1" }, servers: [{ url: options.allowedOrigin }], paths });
const call = (paths: object, tool: string, input: unknown) => run(() => document(paths), tool, input);

test("a query gets the account's token once and never asks for it", async () => {
  const { body, sent } = await call({ ...search("notes"), ...articles }, "search.getNotesFind", { query: { keyword: "tea" } });
  assert.equal(sent.length, 1, JSON.stringify(body));
  const url = new URL(sent[0]!.url);
  assert.deepEqual(url.searchParams.getAll("token"), ["account-token"]);
  assert.equal(url.searchParams.get("keyword"), "tea");
});

test("a form sends the token in the address, not in the body", async () => {
  const { body, sent } = await call({ ...search("notes"), ...articles }, "articles.postArticles", { body: { wxid: "gh_1" } });
  assert.equal(sent.length, 1, JSON.stringify(body));
  assert.deepEqual(new URL(sent[0]!.url).searchParams.getAll("token"), ["account-token"]);
  assert.equal(await sent[0]!.text(), "wxid=gh_1");
});

test("an address the vendor removes or adds changes only its own tool", async () => {
  const before = await call({ ...search("notes"), ...articles }, "search.getNotesFind", { query: { keyword: "tea" } });
  assert.deepEqual(before.names, ["search.getNotesFind", "articles.postArticles"]);
  const after = await call({ ...search("users"), ...articles }, "search.getUsersFind", { query: { keyword: "tea" } });
  assert.deepEqual(after.names, ["search.getUsersFind", "articles.postArticles"]);
  assert.equal(after.sent.length, 1, JSON.stringify(after.body));
});

test("another body's field that happens to be called token stays", async () => {
  const paths = {
    "/api/pages/v1": {
      post: {
        tags: ["Pages"], responses: ok,
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { token: { type: "string" } }, required: ["token"] } } },
        },
      },
    },
  };
  const { body, sent } = await call(paths, "pages.postPages", { body: { token: "next-page" } });
  assert.equal(sent.length, 1, JSON.stringify(body));
  assert.deepEqual(await sent[0]!.json(), { token: "next-page" });
});

test("an answer that is no document is reported as such", async () => {
  for (const answer of [() => new Response(""), () => new Response("{"), () => new Response(null, { status: 204 })]) {
    const { listed } = await run(answer, "search.getNotesFind", {});
    assert.equal(listed.ok, false);
    assert.doesNotMatch(JSON.stringify(listed.error), /JSON Parse|Unexpected end|no response/iu);
  }
});
