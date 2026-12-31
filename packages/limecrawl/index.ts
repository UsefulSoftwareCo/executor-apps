import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  dynamicSkills,
  oauth2,
  object,
  ProviderError,
  router,
  secrets,
  string,
  toolAnnotations,
  withApprovals,
} from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { liveOpenapiRouter } from "apps/openapi";
import { githubSkills } from "apps/skills";
import { icons } from "./icon.js";
import { options } from "./openapi.js";

// Limecrawl's official remote MCP server. Its authorization server (limecrawl.com) supports dynamic
// client registration, S256 PKCE and the token endpoint auth method none, so signing in needs no
// OAuth app of the user's own.
const mcpUrl = "https://api.limecrawl.com/mcp";

// Neither interface has an account endpoint. Reading a job that does not exist is free and tells
// the credentials apart: JOB_NOT_FOUND (404) for valid ones, INVALID_KEY (401) for any others.
const noJob = "00000000-0000-4000-8000-000000000000";

const limecrawl = defineProvider({
  name: "Limecrawl",
  hosts: ["api.limecrawl.com", "limecrawl.com"],
  auth: {
    // First, so the connect page starts with it. Its tokens work only on the MCP server.
    oauth: oauth2({ discover: mcpUrl, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide: "Create a key at [limecrawl.com/keys](https://limecrawl.com/keys). New accounts get 100 free credits, no card.",
      fields: object({
        token: string({ minLength: 1, title: "API key", description: "A key from limecrawl.com/keys, which acts for your account and spends its credits." }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    if (account.method === "oauth") {
      // Not mcpHealth: the server connects and lists its tools with any token, even a revoked one.
      const response = await fetch(mcpUrl, {
        method: "POST",
        signal,
        headers: {
          Authorization: `Bearer ${account.fields.access_token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_request", arguments: { job_id: noJob } },
        }),
      });
      const answer = await decodeJson(
        response,
        object({ result: object({ structuredContent: object({ error: object({ code: string() }) }) }) }),
      );
      const { code } = answer.result.structuredContent.error;
      if (code === "INVALID_KEY") throw new ProviderError({ reason: "unauthorized", status: 401 });
      if (code !== "JOB_NOT_FOUND") throw new Error(`Limecrawl could not check the sign-in (${code})`);
      return;
    }
    const response = await fetch(`https://api.limecrawl.com/v1/jobs/${noJob}`, { signal, headers: { "x-api-key": account.fields.token } });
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
                  (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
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
