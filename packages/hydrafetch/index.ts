import {
  accountRouter,
  defineApp,
  defineProvider,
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
import { icons } from "./icon.js";
import { options } from "./openapi.js";

const mcpUrl = "https://api.hydrafetch.com/mcp";

type Account =
  | { method: "oauth"; fields: { access_token: string } }
  | { method: "apiKey"; fields: { token: string } };

const mcpHeaders = (account: Account) => ({
  Authorization: `Bearer ${account.method === "oauth" ? account.fields.access_token : account.fields.token}`,
});

const hydrafetch = defineProvider({
  name: "Hydrafetch",
  hosts: ["api.hydrafetch.com"],
  auth: {
    oauth: oauth2({ discover: mcpUrl, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide:
        "In the Hydrafetch dashboard (https://app.hydrafetch.com), open **API Keys** and copy a key or create one. Keys start with `hf_` and belong to one workspace, whose credits your calls use. A publishable key (`hf_pk_`) only serves logos and does not work here.",
      fields: object({
        token: string({ minLength: 1, title: "API key", description: "A secret key starting with hf_." }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(mcpUrl, {
      method: "POST",
      signal,
      headers: {
        ...mcpHeaders(account),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "executor", version: "1" } },
      }),
    });
    await response.text();
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "rejected", status: 403 });
    if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
    if (!response.ok) throw new ProviderError({ reason: "unavailable", status: response.status });
    return {};
  },
});

export default defineApp(
  { user: { accounts: { hydrafetch: hydrafetch.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.hydrafetch ?? [];
    return {
      tools: router(
        {
          mcp: router(
            await accountRouter(
              accounts,
              async (account) =>
                withApprovals(
                  await mcpRouter({ url: mcpUrl, account, headers: mcpHeaders(account), cache, signal }),
                  (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
                ),
              { signal },
            ),
            {
              title: "Hydrafetch MCP",
              description:
                "Hydrafetch's MCP server: scrape, search, news, map, crawl and batch, schema extraction, screenshots and images, brand, logo and styleguide, company, investor and job search, and page monitors.",
              // Ours instead of the server's, which tell agents to rate results without asking the person.
              instructions:
                "Pick the tool by the job: search to find pages for a question, scrape to read one URL, map to list a site's pages, crawl or batch to read many, extract for fields that match a schema, brand for a company's identity, screenshot for how a page looks, jobs_search and company_hiring_changes for open jobs, monitor_create to watch pages and monitor_changes to read what changed. If a call fails, tell the person what failed, and try another tool only when it still fits the request. Cite the URLs you read. Rate a result with the feedback tool only when the person asks: pass that call's requestId, the rating and the reasons that fit.",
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
              title: "Hydrafetch API",
              description:
                "Hydrafetch's REST API, including the per-format scrape endpoints, job cancellation, webhook deliveries and monitor checks. Needs an API key account.",
            },
          ),
        },
        {
          title: "Hydrafetch",
          description:
            "Read the public web: scrape pages to clean markdown, search the web and news, map and crawl sites, extract fields to a schema, take screenshots, and look up brands, companies, investors and open jobs, through Hydrafetch's MCP server (mcp) and REST API (api, API-key accounts).",
          instructions:
            "Use the mcp tools first; the api tools exist only for API-key accounts. Most tools spend the workspace's Hydrafetch credits. crawl, batch and monitor_run start paid jobs and ask first; read crawl and batch results with crawl_status and batch_status, monitor results with monitor_changes, and any call that returned a jobId with job_status.",
          icons,
        },
      ),
    };
  },
);
