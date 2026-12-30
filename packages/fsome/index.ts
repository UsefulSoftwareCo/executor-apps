import {
  accountRouter,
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
import { icons } from "./icon.js";

// FSOME's official remote MCP server. It registers clients itself (dynamic client registration),
// so signing in needs no OAuth app of the user's own.
const url = "https://fsome.com/mcp";

type Account =
  | { method: "oauth"; fields: { access_token: string } }
  | { method: "apiKey"; fields: { token: string } };

const headers = (account: Account) => ({
  Authorization: `Bearer ${account.method === "oauth" ? account.fields.access_token : account.fields.token}`,
});

const fsome = defineProvider({
  name: "FSOME",
  hosts: ["fsome.com"],
  auth: {
    oauth: oauth2({ discover: url }),
    apiKey: secrets({
      label: "API key",
      guide: "Create a key in FSOME under [My account, API keys](https://fsome.com/my-account#api-keys).",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});

export default defineApp(
  { user: { accounts: { fsome: fsome.many() } }, icons },
  async ({ user, cache, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.fsome ?? [],
        async (account) =>
          withApprovals(await mcpRouter({ url, account, headers: headers(account), cache, signal }), (tool) =>
            toolAnnotations(tool)?.readOnlyHint === true ? undefined : always(),
          ),
        { signal },
      ),
      {
        title: "FSOME",
        description:
          "Search and enrich human-verified business contacts and companies, and follow funding, acquisitions, leadership changes and news with FSOME.",
        instructions:
          "Records use the person's FSOME credits. Use list_filters and count_records first, which are free, then fetch only the rows you need.",
        icons,
      },
    ),
  }),
);
