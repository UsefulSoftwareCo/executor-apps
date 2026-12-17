import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  object,
  router,
  secrets,
  string,
  withApprovals,
} from "apps";
import { always } from "apps/operations/approval";
import { liveOpenapiRouter } from "apps/openapi";
import { icons } from "./icon.js";
import { revealRouter, uniFiFetch } from "./connector.ts";
import { innerspaceOptions, mobilityOptions, networkOptions, protectOptions, siteManagerOptions } from "./openapi.ts";

// The provider's name and auth are its identity: unchanged from the catalogue app, so accounts fit both.
const unifi = defineProvider({
  name: "UniFi",
  hosts: ["api.ui.com"],
  auth: {
    apiKey: secrets({
      label: "Site Manager API key",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch("https://api.ui.com/v1/hosts?pageSize=1", {
      signal,
      headers: { "X-API-Key": account.fields.token },
    });
    await decodeJson(response, object({}));
  },
});

export default defineApp(
  { user: { accounts: { unifi: unifi.many() } }, icons },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.unifi ?? [],
        (account) => {
          const mount = (options: Omit<Parameters<typeof liveOpenapiRouter>[0], "cache" | "signal" | "account">) =>
            withApprovals(liveOpenapiRouter({ ...options, cache, signal, account }), (tool) =>
              tool.kind === "mutation" ? always() : undefined,
            );
          return router({
            siteManager: mount({ ...siteManagerOptions, fetch: uniFiFetch(fetch, "siteManager") }),
            network: mount({ ...networkOptions, fetch: uniFiFetch(fetch, "network") }),
            protect: mount({ ...protectOptions, fetch: uniFiFetch(fetch, "protect") }),
            innerspace: mount({ ...innerspaceOptions, fetch: uniFiFetch(fetch, "innerspace") }),
            mobility: mount({ ...mobilityOptions, fetch: uniFiFetch(fetch, "mobility") }),
            reveal: revealRouter(account.fields.token),
          });
        },
        { signal },
      ),
      {
        title: "UniFi",
        description:
          "UniFi. siteManager: consoles (hosts), sites, devices, ISP metrics, SD-WAN. network, protect, innerspace: each console's UniFi Network, Protect and InnerSpace applications through the Cloud Connector. mobility: UniFi Mobility workspaces and devices. reveal: one Network or Protect read with credentials shown, after approval.",
        instructions:
          "network, protect and innerspace tools need a consoleId: the id of a host from siteManager.hostsSites.listHosts, whose reportedState.controllers lists each application's version and install state. Network site IDs come from network.sites.getSiteOverviewPage. Errors carry UniFi's message; a rate-limit error says how long to wait. Reads show credentials as <hidden>; reveal.get returns one read in full after an approval. Every write asks for approval; ask a person before any write that changes the network.",
        icons,
      },
    ),
  }),
);
