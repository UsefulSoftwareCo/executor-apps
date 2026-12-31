// Supabase answers a wrong token with 401, and its profile page answers a token with chosen permissions with
// 403. These call the app's connection check against a stand-in Supabase.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppHandler, hostContext } from "apps/host";
import supabase from "../packages/supabase/index.ts";

const handler = createAppHandler(supabase);
const ask = async (command: unknown, bound: unknown) =>
  (await handler(new Request("https://app.invalid", { method: "POST", body: JSON.stringify(command) }), hostContext(bound as Parameters<typeof hostContext>[0]))).json() as Promise<any>;

const check = async (method: "token" | "oauth", answer: () => Response) => {
  const provider = (await ask({ operation: "requirements" }, { app: {}, user: {} })).value.accounts.user.supabase.definition;
  const fields = method === "token" ? { token: "test-secret-token" } : { access_token: "test-secret-token" };
  const sent: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      assert.equal(request.headers.get("authorization"), "Bearer test-secret-token");
      sent.push(`${request.method} ${request.url}`);
      return answer();
    },
    { preconnect: () => {} },
  );
  try {
    return { ...(await ask({ operation: "account-check", requirement: "supabase" }, { app: {}, user: { supabase: { id: "acc_test", provider, method, fields } } })), sent };
  } finally {
    globalThis.fetch = real;
  }
};

const pages = { token: "https://api.supabase.com/v1/profile", oauth: "https://api.supabase.com/v1/organizations" } as const;
const good = {
  token: () => Response.json({ gotrue_id: "user-1", primary_email: "a@example.com", username: "ada" }),
  oauth: () => Response.json([{ id: "1", slug: "acme", name: "Acme" }]),
};
const limited = () => Response.json({ message: "Forbidden resource" }, { status: 403 });
const wrong = () => Response.json({ message: "Invalid access token" }, { status: 401 });
const down = () => Response.json({ message: "down" }, { status: 503 });
const forbidden = (body: string, headers: Record<string, string>) => () => new Response(body, { status: 403, headers });
const json = { "content-type": "application/json" };

const same: [what: string, answer: () => Response, status: number][] = [
  ["a wrong token", wrong, 401],
  ["Supabase is down", down, 503],
  ["a block page", forbidden("<html>Access denied</html>", { "content-type": "text/html" }), 403],
  ["broken JSON", forbidden("{", json), 403],
  ["JSON without a message", forbidden("{}", json), 403],
  ["JSON null", forbidden("null", json), 403],
  ["a rate limit", forbidden('{"message":"Slow down"}', { ...json, "retry-after": "60" }), 403],
];
for (const [method, cases] of Object.entries({
  token: [["a full-access token", good.token, undefined], ["a token with chosen permissions", limited, undefined], ...same],
  oauth: [["a grant", good.oauth, undefined], ["a grant without access to the organization", limited, 403], ...same],
} satisfies Record<string, [string, () => Response, number | undefined][]>) as ["token" | "oauth", [string, () => Response, number | undefined][]][])
  for (const [what, answer, status] of cases)
    test(`${method}: ${what} ${status === undefined ? "is accepted" : `fails with ${status}`}`, async () => {
      const { ok, error, sent } = await check(method, answer);
      assert.deepEqual([ok, error?.status], [status === undefined, status], JSON.stringify(error));
      assert.deepEqual(sent, [`GET ${pages[method]}`]);
    });

test("an account that may read its name is shown by it, others without", async () => {
  assert.equal((await check("token", good.token)).value.accountInfo.username, "ada");
  assert.equal((await check("token", () => Response.json({ gotrue_id: "user-1", primary_email: null, username: "ada" }))).value.accountInfo.username, "ada");
  assert.equal((await check("oauth", good.oauth)).value.accountInfo.displayName, "Acme");
  assert.equal((await check("token", limited)).value?.accountInfo, undefined);
});
