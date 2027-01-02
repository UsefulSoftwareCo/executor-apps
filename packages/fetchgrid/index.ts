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

const fetchgrid = defineProvider({
  name: "FetchGrid",
  hosts: ["api.fetchgrid.cc"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide:
        "Claim an instant free evaluation key in 30 seconds at [api.fetchgrid.cc/get-api-key](https://api.fetchgrid.cc/get-api-key) or a zero-signup $10 prepaid pack at [api.fetchgrid.cc/prepaid](https://api.fetchgrid.cc/prepaid).",
      fields: object({
        token: string({
          minLength: 1,
          title: "API key",
          description: "Bearer API key from api.fetchgrid.cc.",
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch("https://api.fetchgrid.cc/v1/usage", {
      signal,
      headers: { Authorization: `Bearer ${account.fields.token}` },
    });
    await decodeJson(response, object({}));
  },
});

export default defineApp(
  { user: { accounts: { fetchgrid: fetchgrid.many() } }, icons },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.fetchgrid ?? [],
        (account) =>
          withApprovals(liveOpenapiRouter({ ...options, cache, fetch, signal, account }), (tool) =>
            tool.kind === "mutation" ? always() : undefined,
          ),
        { signal },
      ),
      {
        title: "FetchGrid",
        description:
          "Read public Instagram creator profiles, business contact emails, Reels play & save counts, verified account country/region, LinkedIn companies, Facebook pages, and Meta Ad Library creatives.",
        icons,
      },
    ),
  }),
);
