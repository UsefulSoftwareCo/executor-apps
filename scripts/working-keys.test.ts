// A key that a service accepts, but that may not read the page about its user, is still a working key.
// The answers are the services' own: made-up keys were sent to each page, and the limited ones are documented.
import assert from "node:assert/strict";
import { test } from "node:test";
import apify from "../packages/apify/index.ts";
import neon from "../packages/neon/index.ts";
import vercel from "../packages/vercel/index.ts";
import youtube from "../packages/youtube/index.ts";
import { checkAccount } from "./account-check.ts";

const page = "<html>Access denied</html>";
const answer = (body: unknown, status = 200) => () => (body === page ? new Response(page, { status, headers: { "content-type": "text/html" } }) : Response.json(body, { status }));
type Expected = "accepted" | "refused" | { readonly reason: string; readonly status: number };
const accepted = "accepted";
const refused = (reason: string, status: number): Expected => ({ reason, status });

const apps = {
  vercel: (reply: (url: string) => Response) => checkAccount(vercel, "vercel", "apiKey", "token", reply),
  neon: (reply: (url: string) => Response) => checkAccount(neon, "neon", "apiKey", "token", reply),
  apify: (reply: (url: string) => Response) => checkAccount(apify, "apify", "apiKey", "token", reply),
  "youtube oauth": (reply: (url: string) => Response) => checkAccount(youtube, "youtube", "oauth", "access_token", reply),
  "youtube key": (reply: (url: string) => Response) => checkAccount(youtube, "youtube", "apiKey", "token", reply),
};

const user = "https://api.vercel.com/v2/user";
const projects = "https://api.vercel.com/v10/projects?limit=1";
const noUser = answer({ error: { code: "not_found", message: "User not found" } }, 404);
const wrongVercel = answer({ error: { code: "forbidden", message: "Not authorized", invalidToken: true } }, 403);
const google = (status: number, reason: string) => answer({ error: { code: status, message: reason, errors: [{ message: reason, domain: "youtube.quota", reason }] } }, status);
const limited = { error: { type: "insufficient-permissions", message: "You do not have permission to perform this action." } };

const cases: [app: keyof typeof apps, what: string, reply: (url: string) => Response, expected: Expected, pages?: string[]][] = [
  ["vercel", "a full token", answer({ user: { id: "u", username: "ada", email: "a@example.com" } }), accepted, [user]],
  ["vercel", "a token for one team or project", (url) => (url === user ? noUser() : Response.json({ projects: [], pagination: {} })), accepted, [user, projects]],
  ["vercel", "a wrong token", wrongVercel, refused("unauthorized", 403), [user]],
  ["vercel", "a token refused at the projects", (url) => (url === user ? noUser() : wrongVercel()), refused("unauthorized", 403), [user, projects]],
  ["vercel", "an error that comes as a success", (url) => (url === user ? noUser() : Response.json({ error: { code: "forbidden" } })), "refused", [user, projects]],
  ["vercel", "a block page", answer(page, 403), refused("rejected", 403), [user]],
  ["vercel", "null", answer(null, 403), refused("rejected", 403), [user]],
  ["vercel", "a missing page", answer(page, 404), refused("rejected", 404), [user, projects]],
  ["vercel", "an outage", answer({}, 503), refused("unavailable", 503), [user]],

  ["neon", "a personal key", answer({ organizations: [] }), accepted, ["https://console.neon.tech/api/v2/users/me/organizations"]],
  ["neon", "a key of an organization or project", answer({ organizations: [{ id: "org-1", name: "Acme" }] }), accepted],
  ["neon", "a wrong key", answer({ code: "", message: "supplied credentials do not pass authentication" }, 401), refused("unauthorized", 401)],
  ["neon", "a missing page", answer({ message: "not found" }, 404), refused("rejected", 404)],

  ["apify", "a full token", answer({ data: { username: "ada" } }), accepted],
  ["apify", "a token with chosen permissions", answer(limited, 403), accepted],
  ["apify", "a wrong token", answer({ error: { type: "user-or-token-not-found" } }, 401), refused("unauthorized", 401)],
  ["apify", "another refusal", answer({ error: { type: "user-is-blocked" } }, 403), refused("rejected", 403)],
  ["apify", "a block page", answer(page, 403), refused("rejected", 403)],
  ["apify", "null", answer(null, 403), refused("rejected", 403)],

  ...(["youtube oauth", "youtube key"] as const).flatMap((app): typeof cases => [
    [app, "a good sign-in", answer({ kind: "youtube#channelListResponse" }), accepted],
    ...["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"].map((reason): (typeof cases)[number] => [app, `the limit ${reason}`, google(403, reason), refused("rate_limited", 403)]),
    [app, "a missing permission", google(403, "insufficientPermissions"), refused("rejected", 403)],
    [app, "an API that is switched off", google(403, "accessNotConfigured"), refused("rejected", 403)],
    [app, "a block page", answer(page, 403), refused("rejected", 403)],
    [app, "an odd refusal", answer({ error: { errors: [null] } }, 403), refused("rejected", 403)],
    [app, "errors that are no list", answer({ error: { errors: { some: false } } }, 403), refused("rejected", 403)],
  ]),
  ["youtube oauth", "a wrong sign-in", google(401, "authError"), refused("unauthorized", 401)],
  ["youtube key", "a wrong key", answer({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", errors: [{ reason: "badRequest" }], details: [{ reason: "API_KEY_INVALID" }] } }, 400), refused("rejected", 400)],
];

for (const [app, what, reply, expected, pages] of cases)
  test(`${app}: ${what}`, async () => {
    const { ok, error, sent } = await apps[app](reply);
    if (typeof expected === "string") assert.equal(ok, expected === "accepted", JSON.stringify(error));
    else assert.deepEqual([ok, error?.reason ?? "rejected", error?.status ?? error?.fields?.status], [false, expected.reason, expected.status], JSON.stringify(error));
    if (pages !== undefined) assert.deepEqual(sent, pages.map((url) => `GET ${url}`));
  });

test("vercel: a token without a user clears the name of the one before", async () => {
  const { value } = await apps.vercel((url) => (url === user ? noUser() : Response.json({ projects: [], pagination: {} })));
  assert.deepEqual(value, { accountInfo: {} });
});
