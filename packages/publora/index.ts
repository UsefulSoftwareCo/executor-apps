import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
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

// Publora's official remote MCP server. Its authorization server (mcp.publora.com) supports dynamic
// client registration, S256 PKCE and the token endpoint auth method none, so signing in needs no
// OAuth app of the user's own.
const mcpUrl = "https://mcp.publora.com/mcp";

const publora = defineProvider({
  name: "Publora",
  hosts: ["mcp.publora.com", "api.publora.com"],
  auth: {
    // First, so the connect page starts with it. Its tokens are for the MCP server: the REST API's
    // OpenAPI document declares only the x-publora-key API key.
    oauth: oauth2({ discover: mcpUrl, tokenEndpointAuthMethod: "none" }),
    // An API key works on both the REST API (x-publora-key header) and the MCP server (Bearer).
    apiKey: secrets({
      label: "API key",
      guide:
        "In Publora, open **API** in the sidebar (https://app.publora.com) and create a key. It starts with `sk_`. Every plan, the free Starter plan included, has API and MCP access.",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  async health(check) {
    const { account, fetch, signal } = check;
    if (account.method === "oauth") {
      return mcpHealth(check, { url: mcpUrl, headers: { Authorization: `Bearer ${account.fields.access_token}` } });
    }
    const response = await fetch("https://api.publora.com/api/v1/account-context", {
      signal,
      headers: { "x-publora-key": account.fields.token, Accept: "application/json" },
    });
    await decodeJson(response, object({}));
  },
});

function mcpAuthorization(
  account: { method: "apiKey"; fields: { token: string } } | { method: "oauth"; fields: { access_token: string } },
) {
  return { Authorization: `Bearer ${account.method === "oauth" ? account.fields.access_token : account.fields.token}` };
}

// Every account gets the MCP tools; API-key accounts also get the REST API tools, which take only
// API keys.
export default defineApp(
  { user: { accounts: { publora: publora.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.publora ?? [];
    return {
      tools: router(
        {
          mcp: router(
            await accountRouter(
              accounts,
              async (account) =>
                withApprovals(
                  await mcpRouter({ url: mcpUrl, account, headers: mcpAuthorization(account), cache, signal }),
                  (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
                ),
              { signal },
            ),
            {
              title: "Publora MCP",
              description:
                "Publora's MCP server: create, schedule, update and delete posts, upload media, list connected channels, read post and profile statistics, LinkedIn comments, reactions and mentions, and Agency workspaces.",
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
              title: "Publora API",
              description:
                "Publora's REST API: posts, media, connections, platform limits, analytics, LinkedIn engagement, webhooks, post logs and Agency workspaces. Needs an API key account.",
            },
          ),
        },
        {
          title: "Publora",
          description:
            "Schedule and publish social media posts on LinkedIn, X, Instagram, Threads, TikTok, YouTube, Facebook, Bluesky, Mastodon and Telegram, and read their analytics, through Publora's MCP server (mcp, OAuth or API key) or its REST API (api, API key).",
          instructions:
            "Call account_context (getAccountContext in api) before a batch of posts and after a quota or feature error, then list connections and copy each platformId exactly. Times are ISO 8601 in UTC. Instagram, TikTok and YouTube posts need media before scheduling. Read-only tools run without approval; everything else asks.",
          icons,
        },
      ),
    };
  },
);
