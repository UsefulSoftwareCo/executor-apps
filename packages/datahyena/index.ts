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

const mcpUrl = "https://api.datahyena.com/mcp";

type Account =
  | { method: "oauth"; fields: { access_token: string } }
  | { method: "apiKey"; fields: { token: string } };

const mcpHeaders = (account: Account) => ({
  Authorization: `Bearer ${account.method === "oauth" ? account.fields.access_token : account.fields.token}`,
});

const datahyena = defineProvider({
  name: "Datahyena",
  hosts: ["api.datahyena.com"],
  auth: {
    oauth: oauth2({ discover: mcpUrl, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide:
        "In the Datahyena dashboard, open **API keys** (https://app.datahyena.com/keys) and create a key. Keys start with `dh_live_`, act for the workspace that owns them with every scope, and follow the key's allowed IPs and expiry.",
      fields: object({
        token: string({ minLength: 1, title: "API key", description: "A key starting with dh_live_." }),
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
  { user: { accounts: { datahyena: datahyena.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.datahyena ?? [];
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
              title: "Datahyena MCP",
              description:
                "Datahyena's MCP server: funding rounds, acquisitions, executive moves, hiring signals, companies, investors, company timelines and hiring profiles, and the workspace's watchlists.",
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
              title: "Datahyena API",
              description:
                "Datahyena's read-only REST API: the same signals, companies and investors, with bulk timeline and hiring lookups. Needs an API key account.",
            },
          ),
        },
        {
          title: "Datahyena",
          description:
            "Company signals: funding rounds, acquisitions, executive moves and hiring signals, with company and investor records, one-call company timelines, hiring profiles and watchlists, through Datahyena's MCP server (mcp) and REST API (api, API-key accounts).",
          instructions:
            "Use the mcp tools first; the api tools exist only for API-key accounts. Data tools spend one workspace credit per returned record, so ask for small pages. Look a company up with companies or company_timeline before filtering events by its id.",
          icons,
        },
      ),
    };
  },
);
