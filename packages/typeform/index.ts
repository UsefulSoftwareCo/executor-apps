import {
  accountRouter,
  defineApp,
  defineProvider,
  oauth2,
  router,
  toolAnnotations,
  withApprovals,
} from "apps";
import { mcpHealth, mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

const url = "https://api.typeform.com/mcp";

type Account = { method: "oauth"; fields: { access_token: string } };

const headers = (account: Account) => ({ Authorization: `Bearer ${account.fields.access_token}` });

const typeform = defineProvider({
  name: "Typeform",
  hosts: ["api.typeform.com"],
  auth: {
    // Typeform advertises dynamic client registration and per-resource scopes.
    // offline_access is the refresh-token scope named by the authorization-server metadata.
    oauth: oauth2({
      discover: url,
      scopes: [
        "offline_access",
        "accounts:read",
        "automations:read",
        "automations:write",
        "contacts:read",
        "contacts:write",
        "forms:read",
        "forms:write",
        "pages:read",
        "pages:write",
        "responses:read",
        "responses:write",
        "insights:read",
        "webhooks:read",
        "webhooks:write",
        "workspaces:read",
        "workspaces:write",
      ],
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});

export default defineApp(
  { user: { accounts: { typeform: typeform.many() } }, icons },
  async ({ user, cache, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.typeform ?? [],
        async (account) =>
          withApprovals(await mcpRouter({ url, account, headers: headers(account), cache, signal }), (tool) =>
            toolAnnotations(tool)?.readOnlyHint === true ? undefined : always(),
          ),
        { signal },
      ),
      {
        title: "Typeform",
        description: "Forms, themes, automations, contacts and response insights in Typeform.",
        icons,
      },
    ),
  }),
);
