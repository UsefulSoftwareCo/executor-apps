// Runs the gogcli app through the apps host, with the gateway at gog.xapids.com replaced by a
// recording fake. Accounts and tokens are synthetic. Run with `bun test packages/gogcli`.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createAppHandler, hostContext } from "apps/host";
import { commands, type GogCommand, type GogField } from "./commands.ts";
import { plan, toolPath } from "./invocation.ts";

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
    /** With `approve`, the host passes the exact-call approval a user would have given. */
    call: (tool: string, input: unknown, options: { approve?: boolean } = {}) =>
      post({ operation: "call", tool, input }, options.approve ? { ...context, approval: { tool, input } } : context),
    close: () => {
      globalThis.fetch = realFetch;
    },
  };
};

type Host = Awaited<ReturnType<typeof hostApp>>;

const finishedRun = { exit_code: 0, stdout: "{}\n", stderr: "", stdout_truncated: false, files: [], files_truncated: false };

/**
 * Calls a write twice: first without approval, which must stop before any request reaches the
 * gateway, then with the user's approval. Returns the one request the approved call sent.
 */
const approvedCall = async (host: Host, tool: string, input: unknown): Promise<GatewayRequest> => {
  const sent = host.requests.length;
  const unapproved = await host.call(tool, input);
  assert.equal(unapproved.ok ? "ok" : unapproved.error._tag, "HostToolApprovalRequired", `${tool} ran without approval`);
  assert.equal(host.requests.length, sent, `${tool} reached the gateway before approval`);
  const approved = await host.call(tool, input, { approve: true });
  assert.ok(approved.ok, `${tool} failed: ${JSON.stringify(approved)}`);
  const [request, ...more] = host.requests.slice(sent);
  assert.ok(request !== undefined && more.length === 0, `${tool} should send exactly one request`);
  return request;
};

/** A value of a gog field's type, so a call carries every field gog requires. */
const placeholder = (field: GogField): unknown => {
  if (field.enum !== undefined) return field.enum[0];
  if (field.type.startsWith("[]") || field.cumulative === true) return ["placeholder"];
  // gog's Go type, where a pointer such as `*int64` is an optional value of the same type.
  const goType = field.type.replace(/^\*/, "");
  if (goType === "bool") return true;
  if (["int", "int64", "float64"].includes(goType)) return 1;
  return "placeholder";
};

/** The smallest input a command accepts: `account` and each field gog requires. */
const smallestInput = (command: GogCommand) => ({
  account: "av",
  ...Object.fromEntries(plan(command).fields.filter(({ field }) => field.required === true).map(({ key, field }) => [key, placeholder(field)])),
});

describe("gogcli app", () => {
  let host: Awaited<ReturnType<typeof hostApp>>;
  before(async () => {
    host = await hostApp();
  });
  after(() => host.close());

  test("lists gog's 637 commands and gateway.health, with only gog's 120 reads read-only", async () => {
    const tools = await host.tools();
    const commandsPlusHealth = 638;
    const readsPlusHealth = 121;
    assert.equal(tools.length, commandsPlusHealth);
    assert.equal(tools.filter((tool) => tool.readOnly).length, readsPlusHealth);
    const readOnly = new Map(tools.map((tool) => [tool.name, tool.readOnly]));
    for (const name of ["gmail.search", "gmail.thread.get", "drive.ls", "gateway.health"]) assert.equal(readOnly.get(name), true, name);
    for (const name of ["drive.delete", "sheets.deleteDimension", "auth.credentials.set", "config.set"]) assert.equal(readOnly.get(name), false, name);
  });

  test("every write sends nothing until it is approved, then exactly one run", async () => {
    host.answerWith(finishedRun);
    const writes = commands.filter((command) => !command.read);
    const gogWrites = 517;
    assert.equal(writes.length, gogWrites);
    for (const command of writes) {
      const request = await approvedCall(host, toolPath(command).join("."), smallestInput(command));
      assert.equal(request.url, "https://gog.xapids.com/v2/run", command.path);
    }
  });

  test("drive.delete with readonly and force sends exactly gog's own flags, and --json", async () => {
    host.answerWith(finishedRun);

    const request = await approvedCall(host, "drive.delete", { account: "av", fileId: "1AbC", readonly: true, force: true });

    assert.deepEqual(request.body, { args: ["drive", "delete", "--account=av", "--force", "--json", "--readonly", "--", "1AbC"] });
  });

  test("drive.upload with files sends each one to the gateway as { name, content_b64 }", async () => {
    host.answerWith(finishedRun);
    const pdfBase64 = "JVBERi0xLjcK";

    const request = await approvedCall(host, "drive.upload", { account: "av", localPath: "q4.pdf", files: [{ name: "q4.pdf", contentBase64: pdfBase64 }] });

    assert.deepEqual(request.body, {
      args: ["drive", "upload", "--account=av", "--json", "--", "q4.pdf"],
      files: [{ name: "q4.pdf", content_b64: pdfBase64 }],
    });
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
