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

// MartLLM's official remote MCP server (Streamable HTTP). Without credentials it answers 401 with
// resource_metadata naming https://api.martllm.com as its authorization server, which advertises
// dynamic client registration, S256 PKCE, the scope mcp and the token endpoint auth method none,
// so signing in needs no OAuth app of the user's own.
const url = "https://api.martllm.com/mcp/connect";

type Account =
  | { method: "oauth"; fields: { access_token: string } }
  | { method: "apiKey"; fields: { token: string } };

// The OAuth access token is a MartLLM API key on the person's account, so both methods are sent
// the same way, as bearer tokens.
const headers = (account: Account) => ({
  Authorization: `Bearer ${account.method === "oauth" ? account.fields.access_token : account.fields.token}`,
});

const martllm = defineProvider({
  name: "MartLLM",
  hosts: ["api.martllm.com"],
  auth: {
    // First, so the connect page starts with it.
    oauth: oauth2({ discover: url, tokenEndpointAuthMethod: "none" }),
    apiKey: secrets({
      label: "API key",
      guide:
        "In MartLLM, open **Keys** (https://martllm.com/dashboard/keys) and create a key. New keys start with `mart_`, older ones with `ull_`. You can give a key its own spending limit and daily cap.",
      fields: object({
        token: string({
          minLength: 1,
          title: "API key",
          description: "Your MartLLM API key (starts with mart_ or ull_).",
        }),
      }),
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});

export default defineApp({ user: { accounts: { martllm: martllm.many() } }, icons }, async ({ user, cache, signal }) => ({
  tools: router(
    await accountRouter(
      user?.accounts.martllm ?? [],
      async (account) =>
        withApprovals(
          // Only the tools that read (models, prices, quotes, jobs, the library, the balance) carry
          // readOnlyHint; every tool that starts paid work asks for approval.
          await mcpRouter({ url, account, headers: headers(account), cache, signal }),
          (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
        ),
      { signal },
    ),
    {
      title: "MartLLM",
      description:
        "Make videos, pictures, music, speech and 3D models with MartLLM from one prepaid balance: find a model and its price, get a quote for a request, start it and wait for the file.",
      icons,
    },
  ),
}));
