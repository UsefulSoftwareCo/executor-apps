// Runs WacliGateway over a fake fetch. Run with `bun test packages/wacli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { GatewayAccess, GatewayRefused, GatewayTimeout, WacliGateway } from "./gateway.ts";

const accessHeaders = { "CF-Access-Client-Id": "synthetic-id.access", "CF-Access-Client-Secret": "synthetic-secret" };

/** Runs `wacli version` through the real WacliGateway, with the call's fetch answering `respond()`. */
const runWith = (respond: () => Response) => {
  const requests: Request[] = [];
  const callFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return respond();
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
  return { requests, program };
};

/** The run's result when the gateway answers `answer` with status 200. */
const runAgainst = (answer: unknown) => {
  const { requests, program } = runWith(() => Response.json(answer));
  return { requests, result: Effect.runPromise(program) };
};

/** The error the run fails with when the gateway answers `response`. */
const failureFor = (response: () => Response) => {
  const { requests, program } = runWith(response);
  return { requests, error: Effect.runPromise(Effect.flip(program)) };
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

test("given the gateway's 429 rate_limited, run fails with GatewayRefused after one request, with no retry", async () => {
  const rateLimited = { request_id: "req-2", error: { code: "rate_limited", message: "4 requests already open for this caller and tool", limit: "in_flight" } };

  const { requests, error } = failureFor(() => Response.json(rateLimited, { status: 429 }));

  assert.deepEqual(await error, new GatewayRefused({ code: "rate_limited", status: 429, message: "4 requests already open for this caller and tool", limit: "in_flight" }));
  assert.equal(requests.length, 1);
});

test("given a 504 or 524 that Cloudflare wrote, as text or as RFC 9457 JSON, run fails with GatewayTimeout", async () => {
  const cloudflareText = () => new Response("error code: 504", { status: 504 });
  const problemDetails = { type: "https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-504/", title: "Gateway timeout", status: 504, detail: "The origin did not answer in time." };
  const cloudflareProblem = () => Response.json(problemDetails, { status: 504, headers: { "content-type": "application/problem+json" } });
  const readTimeout = () => new Response("error code: 524", { status: 524 });

  assert.deepEqual(await failureFor(cloudflareText).error, new GatewayTimeout({ status: 504 }));
  assert.deepEqual(await failureFor(cloudflareProblem).error, new GatewayTimeout({ status: 504 }));
  assert.deepEqual(await failureFor(readTimeout).error, new GatewayTimeout({ status: 524 }));
});
