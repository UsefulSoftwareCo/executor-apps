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
import { options } from "./openapi.js";

const WhoAmI = object({
  data: object({
    organizationId: string(),
    organizationName: string(),
  }),
});

const ravion = defineProvider({
  name: "Ravion",
  hosts: ["api.ravion.com"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: `
        Create a personal API key or service account API key in the Ravion dashboard under
        **Settings > API Keys** or **Settings > Service Accounts** at [app.ravion.com](https://app.ravion.com).

        API keys are scoped to a single Ravion organization and inherit either your membership role
        (or a narrower permission set) or the service account's role.
      `,
      fields: object({
        token: string({
          minLength: 1,
          title: "API key",
          description: "Ravion personal or service-account API key.",
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch("https://api.ravion.com/auth/whoami", {
      signal,
      headers: { Authorization: `Bearer ${account.fields.token}` },
    });
    const me = await decodeJson(response, WhoAmI);
    return {
      accountInfo: {
        externalId: me.data.organizationId,
        displayName: me.data.organizationName,
      },
    };
  },
});

export default defineApp(
  { user: { accounts: { ravion: ravion.many() } }, icons },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.ravion ?? [],
        (account) =>
          withApprovals(liveOpenapiRouter({ ...options, cache, fetch, signal, account }), (tool) =>
            tool.kind === "mutation" ? always() : undefined,
          ),
        { signal },
      ),
      {
        title: "Ravion",
        description:
          "Manage Ravion projects, environments, CI/CD pipelines, deploys, Terraform stacks, modules, sandboxes, and GitHub Actions runners.",
        icons,
      },
    ),
  }),
);
