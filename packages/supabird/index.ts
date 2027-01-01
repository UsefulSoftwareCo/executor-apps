import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  number,
  oauth2,
  object,
  router,
  secrets,
  string,
  toolAnnotations,
  withApprovals,
} from "apps";
import { mcpHealth, mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { liveOpenapiRouter } from "apps/openapi";
import { icons } from "./icon.js";
import { options } from "./openapi.js";

// SupaBird's official remote MCP server. Its authorization server (api.supabird.io) supports
// dynamic client registration, S256 PKCE and the token endpoint auth method none, so signing in
// needs no OAuth app of the user's own.
const mcpUrl = "https://api.supabird.io/mcp";

const supabird = defineProvider({
  name: "SupaBird",
  hosts: ["api.supabird.io"],
  auth: {
    // First, so the connect page starts with it.
    oauth: oauth2({ discover: mcpUrl, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide:
        "In SupaBird (https://x.supabird.io), open **Profile → API & Apps** and create a key. It is shown once. SupaBird is a paid app with a free trial, and the API needs a Pro plan or a trial.",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  async health(check) {
    const { account, fetch, signal } = check;
    if (account.method === "oauth") {
      return mcpHealth(check, { url: mcpUrl, headers: { Authorization: `Bearer ${account.fields.access_token}` } });
    }
    const response = await fetch("https://api.supabird.io/v1/me", {
      signal,
      headers: { Authorization: `Bearer ${account.fields.token}`, Accept: "application/json" },
    });
    // The account's name and X handle can be null, so only the number of social sets is read.
    await decodeJson(response, object({ social_sets_count: number() }));
    return { accountInfo: { displayName: "SupaBird" } };
  },
});

// An OAuth token is for the MCP server and an API key is for the REST API. Each accountRouter gets
// the accounts of one method, since every account's router there must have the same shape.
export default defineApp(
  { user: { accounts: { supabird: supabird.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.supabird ?? [];
    return {
      tools: router(
        {
          mcp: router(
            await accountRouter(
              accounts.flatMap((account) => (account.method === "oauth" ? [account] : [])),
              async (account) =>
                withApprovals(
                  await mcpRouter({
                    url: mcpUrl,
                    account,
                    headers: { Authorization: `Bearer ${account.fields.access_token}` },
                    cache,
                    signal,
                  }),
                  (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
                ),
              { signal },
            ),
            {
              title: "SupaBird MCP",
              description:
                "SupaBird's MCP server: find viral posts, write in your style, generate ideas, schedule and cross-post, manage posting slots and read reports. Needs an OAuth account.",
            },
          ),
          api: router(
            await accountRouter(
              accounts.flatMap((account) => (account.method === "apiKey" ? [account] : [])),
              (account) =>
                withApprovals(liveOpenapiRouter({ ...options, cache, fetch, signal, account }), (tool) =>
                  tool.kind === "mutation" ? always() : undefined,
                ),
              { signal },
            ),
            {
              title: "SupaBird API",
              description:
                "SupaBird's REST API: posts, drafts, ideas, media, analytics, posting slots and research on posts. Needs an API key account.",
            },
          ),
        },
        {
          title: "SupaBird",
          description:
            "Social media growth agent: find viral content, write in your voice, schedule and cross-post, and review results, through SupaBird's MCP server (mcp, OAuth) or its REST API (api, API key).",
          instructions:
            "Use the mcp tools for OAuth accounts and the api tools for API-key accounts. Read-only tools run without approval; everything else asks. Posting and some research use the account's SupaBird credits.",
          icons,
        },
      ),
    };
  },
);
