// Runs WacliGateway over a fake fetch. Run with `bun test packages/wacli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { GatewayAccess, WacliGateway } from "./gateway.ts";

const accessHeaders = { "CF-Access-Client-Id": "synthetic-id.access", "CF-Access-Client-Secret": "synthetic-secret" };

/** Runs `wacli version` through the real WacliGateway, with the call's fetch answering `answer` with status 200. */
const runAgainst = (answer: unknown) => {
  const requests: Request[] = [];
  const callFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(answer);
  };
  const program = WacliGateway.use((wacli) => wacli.run({ args: ["version"] })).pipe(
    Effect.provide(
      WacliGateway.layer.pipe(
        Layer.provide(Layer.succeed(GatewayAccess, GatewayAccess.of({ headers: accessHeaders }))),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
    Effect.provideService(FetchHttpClient.Fetch, Object.assign(callFetch, { preconnect: () => {} })),
  );
  return { requests, result: Effect.runPromise(program) };
};

const finishedRun = { request_id: "req-1", stderr: "", files: [], stdout_truncated: false, files_truncated: false, duration_ms: 41 };

test("given wacli's exit 1 with its JSON error, run returns the gateway's body rather than failing", async () => {
  const wacliError = '{"success":false,"data":null,"error":"--jid is required"}\n';
  const answer = { ...finishedRun, exit_code: 1, stdout: "", stderr: wacliError };

  const { result } = runAgainst(answer);

  assert.deepEqual(await result, answer);
});

test("given stdout cut at 4 MiB and a field this app doesn't know, run returns both unchanged", async () => {
  const fourMiB = 4 * 1024 * 1024;
  const answer = { ...finishedRun, exit_code: 0, stdout: "x".repeat(fourMiB), stdout_truncated: true, added_by_a_newer_gateway: "kept" };

  const { result } = runAgainst(answer);

  assert.deepEqual(await result, answer);
});

test("run sends one POST /v2/run with both Access headers, only through the call's fetch", async () => {
  const globalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async () => {
      throw new Error("a request went through the global fetch");
    },
    { preconnect: () => {} },
  );
  try {
    const { requests, result } = runAgainst({ ...finishedRun, exit_code: 0, stdout: "wacli 0.28.0\n" });
    await result;

    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request?.method, "POST");
    assert.equal(request?.url, "https://wacli.xapids.com/v2/run");
    assert.equal(request?.headers.get("cf-access-client-id"), "synthetic-id.access");
    assert.equal(request?.headers.get("cf-access-client-secret"), "synthetic-secret");
    assert.deepEqual(await request?.json(), { args: ["version"] });
  } finally {
    globalThis.fetch = globalFetch;
  }
});
