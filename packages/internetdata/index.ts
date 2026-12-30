import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  json,
  object,
  query,
  router,
  secrets,
  string,
} from "apps";
import { icons } from "./icon.js";

const base = "https://api.internetdata.io";

const internetdata = defineProvider({
  name: "InternetData",
  hosts: ["api.internetdata.io"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: "Create a key in the InternetData console at https://app.internetdata.io. A free key answers the basics; a paid plan answers more.",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  // The key's plan and usage: read-only, and 401 for a key that is not valid.
  async health({ account, fetch, signal }) {
    const response = await fetch(`${base}/api/v1/entitlement`, {
      signal,
      headers: { Authorization: `Bearer ${account.fields.token}`, Accept: "application/json" },
    });
    await decodeJson(response, object({}));
  },
});

type Account = { fields: { token: string } };

const internetdataTools = (account: Account, signal: AbortSignal) => {
  const get = async (fetch: typeof globalThis.fetch, path: string) =>
    decodeJson(
      await fetch(`${base}${path}`, {
        signal,
        headers: { Authorization: `Bearer ${account.fields.token}`, Accept: "application/json" },
      }),
      json(),
    );
  return router({
    lookupIp: query(
      {
        description:
          "Look up an IPv4 or IPv6 address: country and location, time zone, ASN and network, company, hosting, VPN, proxy (residential included), Tor and relay flags, anycast, carrier, abuse contact and reverse DNS. Fields beyond the free plan's come back empty on a free key. Omit ip to look up the address Executor calls from, which on Executor Cloud is a server's, not the person's.",
        input: object({ ip: string().optional() }),
      },
      async ({ fetch }, { ip }) => get(fetch, ip === undefined ? "/myip" : `/${encodeURIComponent(ip)}`),
    ),
    lookupAsn: query(
      {
        description:
          "Look up an autonomous system by number (13335 or AS13335): its name, country, registry, allocation date and domain, plus its type, prefixes, peers and upstreams on a paid plan.",
        input: object({ asn: string({ minLength: 1 }) }),
      },
      async ({ fetch }, { asn }) => get(fetch, `/asn/${encodeURIComponent(asn.replace(/^AS/i, ""))}`),
    ),
    lookupDomain: query(
      {
        description:
          "Look up a domain: whether it is registered and which DNS record types it has, plus the records, their networks and more on a paid plan.",
        input: object({ domain: string({ minLength: 1 }) }),
      },
      async ({ fetch }, { domain }) => get(fetch, `/domain/${encodeURIComponent(domain)}`),
    ),
    planAndUsage: query(
      {
        description: "The connected key's plan and what it has used of its quota in the current window.",
        input: object({}),
      },
      async ({ fetch }) => get(fetch, "/api/v1/entitlement"),
    ),
  });
};

export default defineApp({ user: { accounts: { internetdata: internetdata.many() } }, icons }, async ({ user, signal }) => ({
  tools: router(await accountRouter(user?.accounts.internetdata ?? [], (account) => internetdataTools(account, signal), { signal }), {
    title: "InternetData",
    description: "Look up IP addresses, autonomous systems and domains: location, network, company, VPN, proxy, Tor, hosting, abuse contact and DNS.",
    icons,
  }),
}));
