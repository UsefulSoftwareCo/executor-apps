// How hand-written tools reach Factory and report its refusals. Run with `bun test packages/factory`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Schema } from "effect";
import { problem, syntheticKey, withFakeFactory } from "./fake-factory.ts";
import { FactoryApi, runTool } from "./factory-api.ts";

const Whoami = Schema.Struct({ userId: Schema.String });
const readWhoami = FactoryApi.use((api) => api.get("/api/cli/whoami", { extended: undefined }, Whoami));

test("given a 402 from Factory, runTool rejects with an OpenapiResponseError carrying status 402 and Factory's words", async () => {
  const { fetch } = withFakeFactory(() => problem(402, "The audit log requires an enterprise plan"));

  const failure = runTool({ fetch, signal: new AbortController().signal }, { token: syntheticKey, region: "us" }, readWhoami);

  await assert.rejects(failure, (error: { _tag: string; code: string; status: number; message: string }) => {
    assert.deepEqual(
      [error._tag, error.code, error.status, error.message],
      ["OpenapiResponseError", "FactoryRefusal", 402, "Factory answered 402 http_402: The audit log requires an enterprise plan"],
    );
    return true;
  });
});

test("an EU account's requests go to the EU host with the key as a Bearer token", async () => {
  const { fetch, requests } = withFakeFactory(() => Response.json({ userId: "user-1", orgId: "org-1" }), { region: "eu" });

  const whoami = await runTool({ fetch, signal: new AbortController().signal }, { token: syntheticKey, region: "eu" }, readWhoami);

  assert.deepEqual(whoami, { userId: "user-1" });
  assert.equal(requests[0]?.url, "https://api.eu.factory.ai/api/cli/whoami");
  assert.equal(requests[0]?.headers.get("authorization"), `Bearer ${syntheticKey}`);
});

test("given a 2xx body that isn't what the tool expects, the call fails as unavailable rather than returning it", async () => {
  const { provide } = withFakeFactory(() => Response.json({ unexpected: true }));

  const failure = await Effect.runPromise(Effect.flip(provide(readWhoami)));

  assert.equal(failure._tag, "FactoryUnreachable");
});
