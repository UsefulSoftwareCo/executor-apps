// Runs GogGateway over a fake fetch and turns its answers into the tool's envelope.
// Run with `bun test packages/gogcli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Exit, Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { GatewayAccess, GatewayRefused, GogGateway } from "./gateway.ts";
import { envelope } from "./result.ts";

/** Runs gog through the real GogGateway, with the gateway answering every request with `respond()`. */
const runAnswered = (respond: () => Response) => {
  const requests: Request[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return respond();
  };
  const program = GogGateway.use((gog) => gog.run({ args: ["calendar", "events", "--account=alex", "--json"] })).pipe(
    Effect.map(envelope),
    Effect.provide(
      GogGateway.layer.pipe(
        Layer.provide(Layer.succeed(GatewayAccess, GatewayAccess.of({ headers: { "cf-access-client-id": "synthetic-id.access" } }))),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
    Effect.provideService(FetchHttpClient.Fetch, Object.assign(fakeFetch, { preconnect: () => {} })),
  );
  return { requests, exit: Effect.runPromiseExit(program) };
};

/** Runs gog with the gateway answering `answer` with status 200. */
const runAgainst = (answer: unknown) => {
  const { requests, exit } = runAnswered(() => Response.json(answer));
  const result = exit.then((settled) => {
    assert.ok(Exit.isSuccess(settled), `the run should succeed: ${settled}`);
    return settled.value;
  });
  return { requests, result };
};

/** The fields of the GatewayRefused a refused run fails with. */
const refusal = async (exit: ReturnType<typeof runAnswered>["exit"]) => {
  const error = Exit.findErrorOption(await exit);
  assert.ok(Option.isSome(error) && Schema.is(GatewayRefused)(error.value), "the run should fail with GatewayRefused");
  const { status, code, retryAfterSeconds, message } = error.value;
  return { status, code, retryAfterSeconds, message };
};

const finishedRun = { stderr: "", files: [], stdout_truncated: false, files_truncated: false, duration_ms: 120 };

test("given gog's exit 6 with its JSON error, run returns the envelope rather than failing", async () => {
  const gogError = { error: { class: "permission_denied", code: 6, message: "Google API error (403): Request had insufficient authentication scopes." } };
  const stderr = "Google API error (403): Request had insufficient authentication scopes.\n";

  const { result } = runAgainst({ ...finishedRun, exit_code: 6, stdout: `${JSON.stringify(gogError)}\n`, stderr });

  assert.deepEqual(await result, { exitCode: 6, result: gogError, stderr, files: [], stdoutTruncated: false, filesTruncated: false });
});

test("given stdout cut off at 4 MiB, the envelope returns it as text even when the cut text parses as JSON", async () => {
  const fourMiB = 4 * 1024 * 1024;
  const cutTextThatParses = `"${"x".repeat(fourMiB - 2)}"`;

  const { result } = runAgainst({ ...finishedRun, exit_code: 0, stdout: cutTextThatParses, stdout_truncated: true });

  const { result: stdout, stdoutTruncated } = await result;
  assert.equal(stdout, cutTextThatParses);
  assert.equal(stdoutTruncated, true);
});

test("given attachment.bin holding a PDF, files returns a resource typed application/pdf from its bytes", async () => {
  const pdfBase64 = btoa("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  const pdfSize = 29;
  const savedAttachment = { name: "m1_a1_attachment.bin", size: pdfSize, content_b64: pdfBase64 };

  const { result } = runAgainst({ ...finishedRun, exit_code: 0, stdout: "{}", files: [savedAttachment] });

  assert.deepEqual((await result).files, [
    {
      name: "m1_a1_attachment.bin",
      size: pdfSize,
      content: { type: "resource", resource: { uri: "gog:///files/m1_a1_attachment.bin", mimeType: "application/pdf", blob: pdfBase64 } },
    },
  ]);
});

test("run sends POST /v2/run with the account's Access header and the arguments as given", async () => {
  const { requests, result } = runAgainst({ ...finishedRun, exit_code: 0, stdout: "" });
  await result;

  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, "https://gog.xapids.com/v2/run");
  assert.equal(request?.headers.get("cf-access-client-id"), "synthetic-id.access");
  assert.deepEqual(await request?.json(), { args: ["calendar", "events", "--account=alex", "--json"] });
});

test("given 429 with retry-after 1, run fails with GatewayRefused carrying retryAfterSeconds 1 after exactly one request", async () => {
  const rateLimited = { request_id: "req-1", error: { code: "rate_limited", message: "over 120 requests a minute" } };
  const { requests, exit } = runAnswered(() => Response.json(rateLimited, { status: 429, headers: { "retry-after": "1" } }));

  const refused = await refusal(exit);

  assert.equal(requests.length, 1);
  assert.deepEqual(refused, {
    status: 429,
    code: "rate_limited",
    retryAfterSeconds: 1,
    message: "gateway 429 rate_limited: over 120 requests a minute; retry-after 1 s",
  });
});

test("given 504 with Cloudflare's text body, run fails with the status and the background hint only", async () => {
  const { requests, exit } = runAnswered(() => new Response("error code: 504", { status: 504, headers: { "content-type": "text/plain" } }));

  const refused = await refusal(exit);

  assert.equal(requests.length, 1);
  assert.deepEqual(refused, { status: 504, code: undefined, retryAfterSeconds: undefined, message: "gateway 504: the run passed timeoutSeconds; run it again with background: true" });
});

test("given 502 with a body that isn't the gateway's, run fails with the status alone", async () => {
  const { exit } = runAnswered(() => new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }));

  assert.deepEqual(await refusal(exit), { status: 502, code: undefined, retryAfterSeconds: undefined, message: "gateway 502" });
});

test("given 403 tool_disabled, run fails with the gateway's code and message", async () => {
  const disabled = { error: { code: "tool_disabled", message: "gog agent access is off (ended 2027-02-01T00:00:00+01:00)" } };
  const { exit } = runAnswered(() => Response.json(disabled, { status: 403 }));

  assert.deepEqual(await refusal(exit), {
    status: 403,
    code: "tool_disabled",
    retryAfterSeconds: undefined,
    message: "gateway 403 tool_disabled: gog agent access is off (ended 2027-02-01T00:00:00+01:00)",
  });
});
