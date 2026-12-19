import { accountRouter, decodeJson, defineApp, defineProvider, object, plain, router, secrets, string, withApprovals } from "apps";
import { always } from "apps/operations/approval";
import { liveOpenapiRouter } from "apps/openapi";
import { icons } from "./icon.js";
import { analyticsRoutes, analyticsTool } from "./analytics.js";
import type { FactoryAccount } from "./factory-api.js";
import { downloadFileTool, uploadFileTool } from "./files.js";
import { kinds, methods, securitySchemes } from "./openapi.js";
import { listLegacyReportsTool, sendWebhookTool } from "./routes.js";
import { loadSpec, parseRegion, type Region, refusalFetch, regionOrigin } from "./spec.js";
import { waitForBuildTool, waitForRunTool, waitForTurnTool, waitUntilReadyTool } from "./waits.js";

/** The account's region, or the error its health check and tools report. */
const accountRegion = (account: { fields: { region: string } }): Region => {
  const region = parseRegion(account.fields.region);
  if (region === undefined) throw new Error("Enter us or eu as the Region, or leave it blank for US.");
  return region;
};

const factoryAccount = (account: { fields: { token: string; region: string } }): FactoryAccount => ({
  token: account.fields.token,
  region: accountRegion(account),
});

const Whoami = object({ userId: string(), orgId: string() });

const factory = defineProvider({
  name: "Factory",
  hosts: ["api.factory.ai", "api.eu.factory.ai", "app.factory.ai"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: `
        Create a personal API key at https://app.factory.ai/settings/api-keys (it starts with \`fk-\`).
        A service account's key works the same way: on Pro, creating an agent profile creates its service
        account, whose keys you make under that profile; Business and Enterprise can also make standalone
        service accounts. Organizations hosted in Factory's EU region (Enterprise only) enter \`eu\` as the Region.
      `,
      fields: object({
        token: string({ minLength: 1, title: "API key", description: "A Factory personal or service-account API key." }),
        region: plain(
          string({ title: "Region", description: "us (default) or eu: where Factory hosts your organization. Leave blank for US." }),
        ),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const region = accountRegion(account);
    const response = await fetch(`${regionOrigin(region)}/api/cli/whoami`, {
      signal,
      headers: { Authorization: `Bearer ${account.fields.token}` },
    });
    const { userId, orgId } = await decodeJson(response, Whoami);
    return { accountInfo: { externalId: userId, username: `${userId} in ${orgId}` } };
  },
});

export default defineApp(
  { user: { accounts: { factory: factory.many() } }, icons },
  async ({ user, cache, fetch, signal }) => {
    const accounts = user?.accounts.factory ?? [];
    return {
      tools: router(
        {
          sessions: router(await accountRouter(accounts, (account) => router({ waitForTurn: waitForTurnTool(factoryAccount(account)) }), { signal }), {
            title: "Factory sessions",
            description: "Wait for a Droid turn and read Droid's replies.",
          }),
          automations: router(
            await accountRouter(
              accounts,
              (account) =>
                withApprovals(
                  router({ waitForRun: waitForRunTool(factoryAccount(account)), sendWebhook: sendWebhookTool(factoryAccount(account)) }),
                  (tool) => (tool.kind === "mutation" ? always() : undefined),
                ),
              { signal },
            ),
            { title: "Factory automations", description: "Wait for an automation run to finish, and send a delivery to an automation's webhook." },
          ),
          environments: router(await accountRouter(accounts, (account) => router({ waitForBuild: waitForBuildTool(factoryAccount(account)) }), { signal }), {
            title: "Factory environments",
            description: "Wait for an environment's build to finish.",
          }),
          computers: router(
            await accountRouter(
              accounts,
              (account) =>
                withApprovals(
                  router({
                    waitUntilReady: waitUntilReadyTool(factoryAccount(account)),
                    uploadFile: uploadFileTool(factoryAccount(account)),
                    downloadFile: downloadFileTool(factoryAccount(account)),
                  }),
                  (tool) => (tool.kind === "mutation" ? always() : undefined),
                ),
              { signal },
            ),
            { title: "Factory computers", description: "Wait for a computer to become ready, and move whole files to and from its workspace." },
          ),
          analytics: router(
            await accountRouter(
              accounts,
              (account) =>
                router(Object.fromEntries(Object.entries(analyticsRoutes).map(([name, route]) => [name, analyticsTool(factoryAccount(account), route)]))),
              { signal },
            ),
            {
              title: "Factory analytics",
              description: "The nine analytics routes outside Factory's OpenAPI document: sessions, cost, tools, activity, productivity, pull requests, tickets and projects.",
            },
          ),
          readinessReports: router(await accountRouter(accounts, (account) => router({ listLegacyReports: listLegacyReportsTool(factoryAccount(account)) }), { signal }), {
            title: "Factory readiness reports",
            description: "The organization's agent readiness reports through Factory App's own route.",
          }),
          api: router(
            await accountRouter(
              accounts,
              async (account) => {
                const region = accountRegion(account);
                return withApprovals(
                  liveOpenapiRouter({
                    source: { document: await loadSpec(cache) },
                    allowedOrigin: regionOrigin(region),
                    baseUrl: regionOrigin(region),
                    securitySchemes,
                    methods,
                    oauth: [],
                    kinds,
                    cache,
                    fetch: refusalFetch(fetch, region),
                    signal,
                    account,
                  }),
                  (tool) => (tool.kind === "mutation" ? always() : undefined),
                );
              },
              { signal },
            ),
            {
              title: "Factory API",
              description:
                "Every operation in Factory's API: Droid, sessions, computers, environments, automations, AutoWiki, agent profiles, service accounts, organization, analytics and readiness reports.",
            },
          ),
        },
        {
          title: "Factory",
          description:
            "Run Factory's Droid in the cloud and manage sessions, computers, environments, automations, AutoWiki, agent profiles, service accounts and the organization.",
          instructions:
            "Start a cloud Droid turn with api.droid.executeDroidTurn, then read Droid's answer with sessions.waitForTurn, calling it again while done is false. A refusal reads FactoryRefusal (HTTP <status>) with Factory's code and reason; " +
            "plan and feature gates show this way, since every tool is listed on every plan. " +
            "api.analytics holds the two analytics operations in Factory's spec (tokens, users); analytics holds the nine documented outside it.",
          icons,
        },
      ),
    };
  },
);
