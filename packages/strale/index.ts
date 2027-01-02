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
import { documentCache } from "./document.js";
import { icons } from "./icon.js";
import { options } from "./openapi.js";

const strale = defineProvider({
  name: "Strale",
  hosts: ["api.strale.io"],
  auth: {
    apiKey: secrets({
      label: "API key",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch("https://api.strale.io/v1/wallet/balance", {
      signal,
      headers: { Authorization: `Bearer ${account.fields.token}` },
    });
    await decodeJson(response, object({}));
  },
});

export default defineApp(
  { user: { accounts: { strale: strale.many() } }, icons },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.strale ?? [],
        (account) =>
          withApprovals(liveOpenapiRouter({ ...options, cache: documentCache(cache), fetch, signal, account }), (tool) =>
            tool.kind === "mutation" ? always() : undefined,
          ),
        { signal },
      ),
      {
        title: "Strale",
        description: "Run Strale capabilities (company data, compliance and validation checks), solutions, and manage the wallet, transactions and audit records.",
        icons,
      },
    ),
  }),
);
