import {
  accountRouter,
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
import { icons } from "./icon.js";

// Rizamo's official remote MCP server. Its authorization server (app.rizamo.com) supports client ID
// metadata documents, dynamic client registration, S256 PKCE and the token endpoint auth method
// none, so signing in needs no OAuth app of the user's own.
const url = "https://mcp.rizamo.com/mcp";

type Account =
  | { method: "oauth"; fields: { access_token: string } }
  | { method: "apiKey"; fields: { token: string } };

// The server takes an OAuth access token or an API key, both as bearer tokens.
const headers = (account: Account) => ({
  Authorization: `Bearer ${account.method === "oauth" ? account.fields.access_token : account.fields.token}`,
});

const rizamo = defineProvider({
  name: "Rizamo",
  hosts: ["mcp.rizamo.com", "app.rizamo.com"],
  auth: {
    // First, so the connect page starts with it. The person picks the profiles it can reach, or
    // read only, on Rizamo's consent screen.
    oauth: oauth2({ discover: url, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide:
        "In Rizamo, open **Developers** (https://app.rizamo.com/developers) and create an API key. It starts with `rz_live_` and is shown once. You can limit a key to some profiles and scopes.",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});

export default defineApp({ user: { accounts: { rizamo: rizamo.many() } }, icons }, async ({ user, cache, signal }) => ({
  tools: router(
    await accountRouter(
      user?.accounts.rizamo ?? [],
      async (account) =>
        withApprovals(
          await mcpRouter(
            { url, account, headers: headers(account), cache, signal },
            // The tool list needs credentials, so the server's read-only hints are unverified.
            // Asking for a connect link agrees to the charge for the account, the next two are paid
            // from the team's balance, and the last sends a report to Rizamo.
            { get_connect_link: "mutation", refresh_post_metrics: "mutation", search_x_posts: "mutation", send_feedback: "mutation" },
          ),
          (tool) => (tool.kind !== "mutation" && toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
        ),
      { signal },
    ),
    {
      title: "Rizamo",
      description:
        "Create, schedule and publish social media posts on Instagram, Facebook, TikTok, Threads, LinkedIn, YouTube, Google Business Profile, Pinterest, X, Bluesky, Telegram, Discord, Mastodon and Slack, read their analytics, and answer comments, messages and reviews.",
      icons,
    },
  ),
}));
