import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  number,
  object,
  renameTools,
  router,
  secrets,
  string,
  toolAnnotations,
  withApprovals,
} from "apps";
import { McpCredentialsUnverified, mcpHealth, mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

const url = "https://mcp.desearch.ai/mcp";
const description =
  "Search the web and social platforms, read pages, and find people and companies, through Desearch's own MCP server. Searches for people and companies are paid and ask first.";
// Ours instead of the server's, which tell agents to prefer Desearch over their other tools.
const instructions =
  "Searches of people and companies are paid jobs, billed to the person's Desearch balance: say what one costs before starting it. Set max_cost_usd only when the person agreed to that budget, because the whole amount is reserved. Read its progress and results with the status tools, which are free. Web searches and page reads cost a little each and run without asking.";

// The only tools this app offers. The server also lists outreach tools: messages from the person's
// own accounts, campaigns, contacts, and buying domains and mailboxes. This app is for search, so a
// tool that isn't named here stays out, also one the server adds later. Look at what a new tool does
// before adding it.
const searchTools = new Set([
  "company-enrich",
  "company-search",
  "company-search-cancel",
  "company-search-pause",
  "company-search-resume",
  "company-search-status",
  "company-search-tasks",
  "extract",
  "fetch",
  "people-profiles",
  "people-search",
  "people-search-cancel",
  "people-search-export",
  "people-search-pause",
  "people-search-resume",
  "people-search-status",
  "people-search-tasks",
  "search",
  "search-api",
]);

const headers = (account: { fields: { token: string } }) => ({
  Authorization: `Bearer ${account.fields.token}`,
});

const desearch = defineProvider({
  name: "Desearch",
  hosts: ["mcp.desearch.ai", "api.desearch.ai"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: "Create a key in the [Desearch Console](https://console.desearch.ai/api-keys).",
      fields: object({ token: string({ title: "Desearch API key", minLength: 1 }) }),
    }),
  },
  async health(check) {
    try {
      await mcpHealth(check, { url, headers: headers(check.account) });
    } catch (error) {
      if (!(error instanceof McpCredentialsUnverified)) throw error;
      // Desearch exposes MCP discovery anonymously. Its free balance endpoint requires a key.
      const response = await check.fetch("https://api.desearch.ai/desearch/balance", {
        headers: { Authorization: check.account.fields.token },
        redirect: "error",
        signal: check.signal,
      });
      if (!response.ok) throw new Error(`Desearch key verification failed (HTTP ${response.status})`);
      await decodeJson(response, object({ balance_usd: number() }));
    }
  },
});

export default defineApp(
  { user: { accounts: { desearch: desearch.many() } }, icons },
  async ({ user, cache, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.desearch ?? [],
        async (account) =>
          withApprovals(
            renameTools(await mcpRouter({ url, account, headers: headers(account), cache, signal }), (name) =>
              searchTools.has(name) ? name : undefined,
            ),
            (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
          ),
        { signal },
      ),
      { title: "Desearch", description, instructions, icons },
    ),
  }),
);
