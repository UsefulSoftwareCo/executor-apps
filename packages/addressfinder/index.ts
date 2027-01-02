import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  oauth2,
  object,
  router,
  secrets,
  string,
} from "apps";
import { liveOpenapiRouter } from "apps/openapi";
import { icons } from "./icon.js";
import { options } from "./openapi.js";

const addressfinder = defineProvider({
  name: "Addressfinder",
  hosts: ["api.addressfinder.io"],
  auth: {
    apiKey: secrets({
      label: "API key and secret",
      fields: object({
        key: string({ minLength: 1 }),
        secret: string({ minLength: 1 }),
      }),
    }),
    // OAuth 2.0 client credentials (Business and Enterprise plans): the connect page asks for the
    // client id and secret created in the Portal; Executor exchanges them for bearer tokens.
    oauth: oauth2({
      grant: "client_credentials",
      tokenUrl: "https://api.addressfinder.io/oauth/token",
      tokenEndpointAuthMethod: "client_secret_post",
      tokenRequestFormat: "form",
      scopes: ["address", "phone", "email"],
    }),
  },
  // A one-result autocomplete is a cheap read and autocomplete suggestions are not billed.
  async health({ account, fetch, signal }) {
    const url = new URL("https://api.addressfinder.io/api/au/address/autocomplete");
    url.searchParams.set("q", "1 george st sydney");
    url.searchParams.set("max", "1");
    if (account.method === "apiKey") url.searchParams.set("key", account.fields.key);
    const response = await fetch(url.toString(), {
      signal,
      headers: {
        Authorization:
          account.method === "oauth" ? `Bearer ${account.fields.access_token}` : account.fields.secret,
      },
    });
    await decodeJson(response, object({}));
  },
});

/**
 * The description requires the `key` query parameter everywhere, but it only belongs to a key and secret. An OAuth
 * account gets a stand-in for it, so that no tool asks for a key, and it is taken out of the request again.
 */
const withoutKey = (fetcher: typeof fetch) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    url.searchParams.delete("key");
    return fetcher(new Request(url, request));
  }) as typeof fetch;

// Every operation is a GET with no side effects, so no approvals are needed. Some lookups are billed
// by the vendor when they return a result: AU and NZ address metadata, AU address verification, NZ
// address verification and reverse geocoding, email and phone verification, and international
// metadata. Autocomplete suggestions are not billed.
export default defineApp(
  { user: { accounts: { addressfinder: addressfinder.many() } }, icons },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.addressfinder ?? [],
        (account) =>
          liveOpenapiRouter({
            ...options,
            cache,
            fetch: account.method === "apiKey" ? fetch : withoutKey(fetch),
            signal,
            account,
            parameterDefaults: { query: { key: account.method === "apiKey" ? String(account.fields.key) : "not-needed" } },
          }),
        { signal },
      ),
      {
        title: "Addressfinder",
        description:
          "Address autocomplete, metadata, verification and reverse geocoding for Australia and New Zealand, international address lookup, and email and phone verification.",
        icons,
      },
    ),
  }),
);
