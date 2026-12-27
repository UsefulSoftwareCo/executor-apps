import {
  accountRouter,
  defineApp,
  defineProvider,
  dynamicSkills,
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
import { githubSkills } from "apps/skills";
import { icons } from "./icon.js";
import { options } from "./openapi.js";

// Limecrawl's official remote MCP server. Its authorization server (limecrawl.com) supports dynamic
// client registration, S256 PKCE and the token endpoint auth method none, so signing in needs no
// OAuth app of the user's own.
const mcpUrl = "https://api.limecrawl.com/mcp";

// The API has no account endpoint. Reading a job that does not exist is free and tells the keys
// apart: a valid key gets 404, any other key 401.
const noJob = "https://api.limecrawl.com/v1/jobs/00000000-0000-4000-8000-000000000000";

// Only reads public data, with a GET to one of the REST API's endpoints. The server does not set
// readOnlyHint, because a call spends credits; the same reads run without approval under `api`.
const publicReads = new Set(["call_endpoint"]);

const limecrawl = defineProvider({
  name: "Limecrawl",
  hosts: ["api.limecrawl.com", "limecrawl.com"],
  auth: {
    // First, so the connect page starts with it. Its tokens work only on the MCP server.
    oauth: oauth2({ discover: mcpUrl, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide: "Create a key at [limecrawl.com/keys](https://limecrawl.com/keys). New accounts get 100 free credits, no card.",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  async health(check) {
    const { account, fetch, signal } = check;
    if (account.method === "oauth") {
      return mcpHealth(check, { url: mcpUrl, headers: { Authorization: `Bearer ${account.fields.access_token}` } });
    }
    const response = await fetch(noJob, { signal, headers: { "x-api-key": account.fields.token } });
    if (response.status !== 404) throw new Error(`Limecrawl refused the API key (HTTP ${response.status})`);
  },
});

// OAuth accounts get the MCP tools and API-key accounts the REST API tools. Each accountRouter gets
// the accounts of one method, since every account's router there must have the same shape.
export default defineApp(
  { user: { accounts: { limecrawl: limecrawl.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.limecrawl ?? [];
    return {
      dynamicSkills: dynamicSkills({
        list: () => githubSkills({ repo: "limecrawl/social-data-skills", path: "skills", fetch, signal, cache }),
      }),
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
                  (tool, name) =>
                    toolAnnotations(tool)?.readOnlyHint === true || publicReads.has(name) ? undefined : always(),
                ),
              { signal },
            ),
            {
              title: "Limecrawl MCP",
              description:
                "Limecrawl's MCP server: find an endpoint, read its arguments and call it. Reaches every data endpoint. Needs an OAuth account.",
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
              title: "Limecrawl API",
              description: "Limecrawl's REST API, one typed tool per endpoint. Needs an API key account.",
            },
          ),
        },
        {
          title: "Limecrawl",
          description:
            "Read public data: posts, comments, profiles, transcripts, ads and shop listings from TikTok, Instagram, YouTube, Reddit, X, Facebook, Threads, Pinterest and more, through Limecrawl's MCP server (mcp, OAuth) or its REST API (api, API key).",
          instructions:
            "Use the mcp tools for OAuth accounts and the api tools for API-key accounts. Every call costs the credits its description or answer states; failed calls cost nothing. A slow call answers with a job_id and no data: read the job with that id, for free, until it has succeeded. A list answer has pagination.next_cursor: pass it as cursor for the next page.",
          icons,
        },
      ),
    };
  },
);
