// Daytona has two platforms, and a sandbox of one is a 404 on the other. These call the app against a
// stand-in Daytona: only the public API descriptions are downloaded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppHandler, hostContext, type HostContext } from "apps/host";
import { Effect } from "effect";
import daytona from "../packages/daytona/index.ts";
import { apis } from "../packages/daytona/openapi.ts";

const v2Id = "sbx_4kQm9TzVb2LxWp7R";
const v0Id = "0b6c5c43-7a52-4c1f-9a42-3f0c3d7f2a11";
const onV0 = /This is Daytona v2.*use the platform and toolbox tools/u;
const onV2 = /This is Daytona v0.*use the v2\.platform and v2\.toolbox tools/u;

function memoryCache(): NonNullable<HostContext["cache"]> {
  const entries = new Map<string, any>();
  const read = (key: string) => entries.get(key) ?? null;
  return {
    transport: (command) =>
      Effect.sync(() => {
        switch (command.operation) {
          case "read":
            return command.keys.map(read);
          case "acquire":
            return { entry: read(command.key), lease: "lease", reads: (command.reads ?? []).map(read) };
          case "publish":
            entries.set(command.key, command.entry);
            return true;
          case "write":
            for (const { key, entry } of command.entries) entries.set(key, entry);
            return true;
          default:
            return true;
        }
      }),
    background: () => Effect.void,
  };
}

const descriptions = new Map<string, Promise<string>>();
const real = globalThis.fetch;
const describe = (url: string) => {
  const known = descriptions.get(url) ?? real(url).then((response) => response.text());
  descriptions.set(url, known);
  return known;
};

/** Runs `work` with every request answered by `answer`, except for descriptions that are not `gone`. */
async function standIn<A>(answer: (url: URL) => Response, work: (sent: string[]) => Promise<A>, gone = "nothing"): Promise<A> {
  const sources = new Set<string>(Object.values(apis).map(({ source }) => source.url));
  const sent: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (sources.has(request.url)) {
        if (request.url.startsWith(gone)) return new Response("gone", { status: 404 });
        return new Response(await describe(request.url), { headers: { "content-type": "application/json" } });
      }
      assert.equal(request.headers.get("authorization"), "Bearer test-secret-token");
      sent.push(`${request.method} ${request.url}`);
      return answer(new URL(request.url));
    },
    { preconnect: () => {} },
  );
  try {
    return await work(sent);
  } finally {
    globalThis.fetch = real;
  }
}

const handler = createAppHandler(daytona);
const ask = async (command: unknown, bound: unknown, approval?: HostContext["approval"]) =>
  (await handler(new Request("https://app.invalid", { method: "POST", body: JSON.stringify(command) }), {
    ...hostContext(bound as Parameters<typeof hostContext>[0], approval),
    cache: memoryCache(),
  })).json() as Promise<any>;
const none = { app: {}, user: {} };
const account = async () => {
  const requirements = await ask({ operation: "requirements" }, none);
  return { id: "acc_test", provider: requirements.value.accounts.user.daytona.definition, method: "apiKey", fields: { token: "test-secret-token" } };
};
const call = async (tool: string, input: unknown, approved = false) => {
  const command = { tool, input: { accountId: "acc_test", input } };
  return ask({ operation: "call", ...command }, { app: {}, user: { daytona: [await account()] } }, approved ? command : undefined);
};
const check = async () => ask({ operation: "account-check", requirement: "daytona" }, { app: {}, user: { daytona: await account() } });

const missing = () => Response.json({ code: "NOT_FOUND", message: "not found" }, { status: 404 });

test("a 404 for the other platform's sandbox says where to look", async () => {
  const cases: [tool: string, path: Record<string, string>, hint: RegExp | undefined, url: string][] = [
    ["v2.platform.sandboxes.getSandbox", { sandbox_id: v0Id }, onV0, `https://api.daytona.com/sandboxes/${v0Id}`],
    ["v2.platform.sandboxes.getSandbox", { sandbox_id: v2Id }, undefined, `https://api.daytona.com/sandboxes/${v2Id}`],
    ["v2.toolbox.processes.listProcesses", { sandboxId: v0Id }, onV0, `https://api.daytona.com/toolbox/${v0Id}/processes`],
    ["v2.toolbox.processes.listProcesses", { sandboxId: v2Id }, undefined, `https://api.daytona.com/toolbox/${v2Id}/processes`],
    ["platform.sandbox.getSandbox", { sandboxIdOrName: v2Id }, onV2, `https://app.daytona.io/api/sandbox/${v2Id}`],
    ["platform.sandbox.getSandbox", { sandboxIdOrName: "my-box" }, onV2, "https://app.daytona.io/api/sandbox/my-box"],
    ["platform.sandbox.getSandbox", { sandboxIdOrName: v0Id }, undefined, `https://app.daytona.io/api/sandbox/${v0Id}`],
    ["toolbox.info.getVersion", { sandboxId: v2Id }, onV2, `https://proxy.app.daytona.io/toolbox/${v2Id}/version`],
  ];
  for (const [tool, path, hint, url] of cases)
    await standIn(missing, async (sent) => {
      const { error } = await call(tool, { path });
      assert.deepEqual(sent, [`GET ${url}`]);
      assert.match(error.message, /not found/u);
      if (hint === undefined) assert.doesNotMatch(error.message, /This is Daytona/u);
      else assert.match(error.message, hint);
    });
});

test("running a command in a v2 sandbox asks first", async () => {
  const input = { path: { sandboxId: v2Id }, query: { waitMs: 5000, logs: "text" }, body: { shellCommand: "echo hi" } };
  await standIn(() => Response.json({ id: "p1" }, { status: 201 }), async (sent) => {
    assert.equal((await call("v2.toolbox.processes.createProcess", input)).error._tag, "HostToolApprovalRequired");
    assert.deepEqual(sent, []);
    assert.equal((await call("v2.toolbox.processes.createProcess", input, true)).ok, true);
    assert.deepEqual(sent, [`POST https://api.daytona.com/toolbox/${v2Id}/processes?waitMs=5000&logs=text`]);
  });
});

test("a key is good when either platform takes it", async () => {
  const taking = (...hosts: string[]) => (url: URL) => (hosts.includes(url.host) ? Response.json({ id: "x" }) : Response.json({ message: "unauthorized" }, { status: 401 }));
  assert.equal((await standIn(taking("api.daytona.com"), check)).ok, true);
  assert.equal((await standIn(taking("app.daytona.io"), check)).ok, true);
  assert.equal((await standIn(taking(), check)).error.status, 401);
});

test("v2 keeps working when Daytona takes v0's descriptions down", async () => {
  const found = () => Response.json({ id: v2Id });
  await standIn(found, async (sent) => {
    await call("v2.platform.sandboxes.getSandbox", { path: { sandbox_id: v2Id } });
    assert.deepEqual(sent, [`GET https://api.daytona.com/sandboxes/${v2Id}`]);
  }, "https://www.daytona.io/");
});
