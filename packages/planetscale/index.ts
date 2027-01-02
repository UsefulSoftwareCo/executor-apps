import {
  accountRouter,
  array,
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

const mcpUrl = "https://mcp.pscale.dev/mcp/planetscale";
const bearer = (account: { fields: { access_token: string } }) => ({
  Authorization: `Bearer ${account.fields.access_token}`,
});

const planetscale = defineProvider({
  name: "PlanetScale",
  hosts: ["api.planetscale.com", "app.planetscale.com", "auth.planetscale.com", "mcp.pscale.dev"],
  auth: {
    oauth2: oauth2({ discover: mcpUrl }),
    token: secrets({
      label: "Service token",
      fields: object({
        // Sent verbatim as the Authorization header.
        token: string({ minLength: 3 }),
      }),
    }),
  },
  async health(check) {
    const { account, fetch, signal } = check;
    if (account.method === "oauth2") return mcpHealth(check, { url: mcpUrl, headers: bearer(account) });
    const response = await fetch("https://api.planetscale.com/v1/organizations?per_page=1", {
      signal,
      headers: { Authorization: account.fields.token, Accept: "application/json" },
    });
    const list = await decodeJson(
      response,
      object({ data: array(object({ id: string(), name: string() })) }),
    );
    const organization = list.data[0];
    if (!organization) throw new Error("PlanetScale credential has access to no organizations");
    return { accountInfo: { externalId: organization.id, username: organization.name } };
  },
});

export default defineApp(
  { user: { accounts: { planetscale: planetscale.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.planetscale ?? [];
    return {
      tools: router(
        {
          mcp: router(
            await accountRouter(
              accounts.filter((account) => account.method === "oauth2"),
              async (account) =>
                withApprovals(
                  await mcpRouter({ url: mcpUrl, account, headers: bearer(account), cache, signal }),
                  (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
                ),
              { signal },
            ),
            {
              title: "PlanetScale MCP",
              description:
                "PlanetScale's MCP server: run SQL, inspect schemas, search documentation and investigate query performance.",
            },
          ),
          api: router(
            await accountRouter(
              accounts,
              (account) =>
                withApprovals(liveOpenapiRouter({ ...options, cache, fetch, signal, account }), (tool) =>
                  tool.kind === "mutation" ? always() : undefined,
                ),
              { signal },
            ),
            {
              title: "PlanetScale API",
              description:
                "PlanetScale's REST API: organizations, databases, branches, deploy requests, backups, passwords and workflows.",
            },
          ),
        },
        {
          title: "PlanetScale",
          description:
            "Run SQL, inspect schemas and search documentation through PlanetScale's MCP server (mcp). Manage databases, branches, deploy requests and backups through the REST API (api).",
          instructions:
            "Use the mcp tools first. Service-token accounts have the api tools only.",
          icons,
        },
      ),
    };
  },
);
