import {
  accountRouter,
  defineApp,
  defineProvider,
  oauth2,
  renameTools,
  router,
  toolAnnotations,
  withApprovals,
} from "apps";
import { mcpHealth, mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

const url = "https://mcp.withjumpseat.com/mcp";
const headers = (account: { fields: { access_token: string } }) => ({
  Authorization: `Bearer ${account.fields.access_token}`,
});

const jumpseat = defineProvider({
  name: "Jumpseat",
  hosts: ["mcp.withjumpseat.com", "auth.withjumpseat.com"],
  auth: {
    oauth: oauth2({ discover: url, tokenEndpointAuthMethod: "none" }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});

// Discovery advertises flights:read and flights:write. These tools also require
// trip scopes at both client registration and consent, even for existing users.
const tripTools = new Set(["get-my-trips", "get-trip-details", "create-trip", "update-trip", "add-flights-to-trip"]);

export default defineApp(
  { user: { accounts: { jumpseat: jumpseat.many() } }, icons },
  async ({ user, cache, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.jumpseat ?? [],
        async (account) =>
          withApprovals(
            renameTools(await mcpRouter({ url, account, headers: headers(account), cache, signal }), (name) =>
              tripTools.has(name) ? undefined : name,
            ),
            (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
          ),
        { signal },
      ),
      {
        title: "Jumpseat",
        description: "Search and track flights, check connections, import itineraries and see travel shared by friends.",
        instructions:
          "Preview itineraries and confirm the flights with the user before importing. Omit trip_name from import-itinerary because this connection has flight permissions only.",
        icons,
      },
    ),
  }),
);
