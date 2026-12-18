// Runs the gogcli app through the apps host, with the gateway at gog.xapids.com replaced by a
// recording fake. Accounts and tokens are synthetic. Run with `bun test packages/gogcli`.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createAppHandler, hostContext } from "apps/host";

/** One request as the fake gateway received it. */
interface GatewayRequest {
  readonly method: string;
  readonly url: string;
  readonly clientId: string | null;
  readonly body: unknown;
}

const serviceToken = { clientId: "synthetic-id.access", clientSecret: "synthetic-secret" };

type Result = { readonly ok: true; readonly value: any } | { readonly ok: false; readonly error: { readonly _tag: string } };

/** The app in an in-process host, with one connected service token and a fake gateway. */
const hostApp = async () => {
  const app = (await import("./index.ts")).default;
  const handler = createAppHandler(app);
  const requests: GatewayRequest[] = [];
  let answer: unknown = {};
  const realFetch = globalThis.fetch;
  const fakeGateway = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname !== "gog.xapids.com") throw new Error(`fake gateway refused ${request.url}`);
    const text = await request.text();
    requests.push({ method: request.method, url: request.url, clientId: request.headers.get("cf-access-client-id"), body: text === "" ? undefined : JSON.parse(text) });
    return Response.json(answer);
  };
  globalThis.fetch = Object.assign(fakeGateway, { preconnect: () => {} });
  const post = async (command: unknown, context: unknown): Promise<Result> =>
    (await handler(new Request("http://app.invalid/", { method: "POST", body: JSON.stringify(command) }), context as never)).json();
  const declared = await post({ operation: "requirements" }, hostContext({ app: {}, user: {} } as never));
  assert.ok(declared.ok, "requirements failed");
  const { definition } = declared.value.accounts.user.gateway;
  const account = { id: "acc_test1", provider: definition, method: "serviceToken", generation: 1, fields: serviceToken };
  const context = hostContext({ app: {}, user: { gateway: account } } as never);
  return {
    requests,
    answerWith: (next: unknown) => {
      answer = next;
    },
    tools: async (): Promise<readonly { name: string; readOnly: boolean }[]> => {
      const listed = await post({ operation: "inspect", detail: "summary" }, context);
      assert.ok(listed.ok, `inspect failed: ${JSON.stringify(listed)}`);
      return listed.value.tools;
    },
    call: (tool: string, input: unknown) => post({ operation: "call", tool, input }, context),
    close: () => {
      globalThis.fetch = realFetch;
    },
  };
};

describe("gogcli app", () => {
  let host: Awaited<ReturnType<typeof hostApp>>;
  before(async () => {
    host = await hostApp();
  });
  after(() => host.close());

  test("lists gog's 120 reads and gateway.health, all read-only", async () => {
    const tools = await host.tools();
    const readsPlusHealth = 121;
    assert.equal(tools.length, readsPlusHealth);
    assert.ok(tools.every((tool) => tool.readOnly));
    const names = tools.map((tool) => tool.name);
    for (const name of ["gmail.search", "gmail.get", "gmail.thread.get", "drive.ls", "gateway.health"]) assert.ok(names.includes(name), name);
    assert.ok(!names.includes("drive.delete"), "a write is listed");
  });

  test("gmail.search sends gog's arguments to POST /v2/run with the service token, and returns the envelope", async () => {
    const threadsFromGog = { threads: [{ id: "thread-1" }] };
    host.answerWith({ exit_code: 0, stdout: `${JSON.stringify(threadsFromGog)}\n`, stderr: "", stdout_truncated: false, files: [], files_truncated: false });
    const sent = host.requests.length;

    const called = await host.call("gmail.search", { account: "av", query: ["newer_than:7d", "-label:inbox"], max: 3 });

    assert.ok(called.ok, JSON.stringify(called));
    assert.deepEqual(host.requests.slice(sent), [
      {
        method: "POST",
        url: "https://gog.xapids.com/v2/run",
        clientId: serviceToken.clientId,
        body: { args: ["gmail", "search", "--max=3", "--account=av", "--json", "--", "newer_than:7d", "-label:inbox"] },
      },
    ]);
    assert.deepEqual(called.value, { exitCode: 0, result: threadsFromGog, stderr: "", files: [], stdoutTruncated: false, filesTruncated: false });
  });

  test("gateway.health returns the gateway's answer with the app's gog version beside it", async () => {
    host.answerWith({ ok: true, api_version: "v2", gog_version: "0.49.0" });

    const called = await host.call("gateway.health", {});

    assert.ok(called.ok, JSON.stringify(called));
    assert.deepEqual(called.value, {
      ok: true,
      api_version: "v2",
      gog_version: "0.49.0",
      app: { gogVersion: "0.49.0", gogBuild: "v0.49.0 (df570bf4 2026-12-09T17:37:02Z)" },
      sameGogVersion: true,
    });
    assert.equal(host.requests.at(-1)?.url, "https://gog.xapids.com/v2/health");
  });
});
