import { accountRouter, defineApp, defineProvider, oauth2, router, toolAnnotations, withApprovals } from "apps";
import { McpCredentialsUnverified, mcpHealth, mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

// LogBrew's official remote MCP server. The authorization server is the app origin.
const url = "https://logbrew.co/mcp";

type Account = { method: "oauth"; fields: { access_token: string } };

const headers = (account: Account) => ({ Authorization: `Bearer ${account.fields.access_token}` });

const logbrew = defineProvider({
  name: "LogBrew",
  hosts: ["logbrew.co"],
  auth: {
    // The server advertises dynamic client registration, Client ID Metadata Documents and S256
    // PKCE. Discovery requests the protected-resource scopes_supported (read, write).
    oauth: oauth2({ discover: url }),
  },
  async health(check) {
    try {
      await mcpHealth(check, { url, headers: headers(check.account) });
    } catch (error) {
      // The server also answers without a token, so mcpHealth can't tell whether it needs one. It
      // does refuse a token it doesn't know (401 on initialize), and reached this point by accepting
      // the account's.
      if (!(error instanceof McpCredentialsUnverified && error.anonymous === "answered")) throw error;
    }
  },
});

export default defineApp(
  { user: { accounts: { logbrew: logbrew.many() } }, icons },
  async ({ user, cache, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.logbrew ?? [],
        async (account) =>
          withApprovals(await mcpRouter({ url, account, headers: headers(account), cache, signal }), (tool) =>
            toolAnnotations(tool)?.readOnlyHint === true ? undefined : always(),
          ),
        { signal },
      ),
      {
        title: "LogBrew",
        description:
          "Production errors from LogBrew: issues with their stack traces, logs, traces and the release that shipped them, plus metrics, product analytics and releases. Tools that change data (resolve, assign, archive or reprioritize an issue, create a project or key) ask for approval.",
        icons,
      },
    ),
  }),
);
