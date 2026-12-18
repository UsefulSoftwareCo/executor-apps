// Runs GogGateway over a fake fetch and turns its answers into the tool's envelope.
// Run with `bun test packages/gogcli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { GatewayAccess, GogGateway } from "./gateway.ts";
import { envelope } from "./result.ts";

/** Runs gog through the real GogGateway, with the gateway answering `answer` with status 200. */
const runAgainst = (answer: unknown) => {
  const requests: Request[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(answer);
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
  return { requests, result: Effect.runPromise(program) };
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
