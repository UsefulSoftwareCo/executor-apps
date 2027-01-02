import {
  type AppCache,
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  json,
  number,
  object,
  plain,
  raw,
  router,
  secrets,
  string,
  withApprovals,
} from "apps";
import { always } from "apps/operations/approval";
import { liveOpenapiRouter } from "apps/openapi";
import { icons } from "./icon.js";
import { infrastructureRouter } from "./infrastructure.js";
import { options } from "./openapi.js";
import { ociRequest, signingFetch, type OciCredentials } from "./signing.js";

type Fetch = typeof fetch;
type ClientFields = { domain: string; clientId: string; clientSecret: string };

// An identity domain is served from https://idcs-<32 hex>.identity.oraclecloud.com. Credentials only ever go to
// that origin, and the provider's `hosts` limit them to identity.oraclecloud.com as well.
function originOf(raw: string): string {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error("Enter your identity domain URL, for example https://idcs-<32 hex digits>.identity.oraclecloud.com.");
  }
  if (url.protocol !== "https:") throw new Error("The identity domain must be reached over https.");
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "")
    throw new Error("Enter only the identity domain URL, with no path.");
  if (!/^idcs-[a-f0-9]{32}\.identity\.oraclecloud\.com$/i.test(url.hostname))
    throw new Error("Enter the identity domain URL, for example idcs-1234567890abcdef1234567890abcdef.identity.oraclecloud.com.");
  return url.origin;
}

// Client credentials with the application's own scopes: the token carries the app roles granted to the client.
async function accessToken(origin: string, fields: ClientFields, fetcher: Fetch, signal: AbortSignal | undefined) {
  const basic = btoa(`${fields.clientId}:${fields.clientSecret}`);
  const response = await fetcher(`${origin}/oauth2/v1/token`, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      Authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "urn:opc:idm:__myscopes__" }).toString(),
  });
  return decodeJson(response, object({ access_token: string(), expires_in: number().optional() }));
}

// Wraps fetch so requests to the identity domain carry a bearer token minted from the client's credentials;
// other requests (such as fetching the Swagger document) pass through untouched, as do the OAuth endpoints that
// take a client's own credentials (token, introspect, revoke).
const clientAuthenticated = new Set(["/oauth2/v1/token", "/oauth2/v1/introspect", "/oauth2/v1/revoke"]);
function authorizedFetch(origin: string, fields: ClientFields, fetcher: Fetch): Fetch {
  let cached: { token: string; expires: number } | undefined;
  const token = async (signal: AbortSignal | undefined) => {
    if (cached !== undefined && cached.expires > Date.now()) return cached.token;
    const t = await accessToken(origin, fields, fetcher, signal);
    cached = { token: t.access_token, expires: Date.now() + Math.max((t.expires_in ?? 3600) - 120, 60) * 1000 };
    return t.access_token;
  };
  return (async (input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    // Swap the minted token in where the operation asks for the account (openapi.ts fills the scheme with the
    // client secret); public operations go without it.
    const asked = request.headers.get("Authorization") === `Bearer ${fields.clientSecret}`;
    if (target.origin !== origin || clientAuthenticated.has(target.pathname) || !asked) return fetcher(request);
    request.headers.set("Authorization", `Bearer ${await token(request.signal)}`);
    return fetcher(request);
  }) as Fetch;
}

const oracleCloudIdentity = defineProvider({
  name: "Oracle Cloud Identity",
  hosts: ["*.identity.oraclecloud.com"],
  auth: {
    // A confidential application in the identity domain with the Client Credentials grant and an Identity
    // Domain Administrator (or narrower) app role (Integrated applications > Add application > Confidential).
    clientCredentials: secrets({
      label: "Confidential application (client credentials)",
      fields: object({
        domain: plain(string({ minLength: 1 })),
        clientId: plain(string({ minLength: 1 })),
        clientSecret: string({ minLength: 1 }),
      }),
    }),
    // An access token minted elsewhere (for example a short-lived one from the application's token endpoint).
    token: secrets({
      label: "Access token",
      fields: object({
        domain: plain(string({ minLength: 1 })),
        token: string({ minLength: 1 }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const origin = originOf(account.fields.domain);
    // A client-credentials account mints its token here: authorizedFetch swaps one in only for operations
    // whose security asks for the account.
    const bearer =
      account.method === "clientCredentials"
        ? (await accessToken(origin, account.fields, fetch, signal)).access_token
        : account.fields.token;
    const response = await fetch(`${origin}/admin/v1/Users?count=1&attributes=id`, {
      signal,
      headers: { Accept: "application/json", Authorization: `Bearer ${bearer}` },
    });
    // 403 means the token is valid but its app role cannot list users.
    if (response.status !== 403) await decodeJson(response, json());
    const host = new URL(origin).host;
    return {
      accountInfo: {
        externalId: account.method === "clientCredentials" ? `${host}:${account.fields.clientId}` : host,
        displayName: host,
      },
    };
  },
});

// OCI's own APIs (compute, networking, block storage, IAM compartments) take requests signed with a user's API
// key, not identity-domain tokens, so they get their own provider and account slot.
//
// What the app can read: the private key is raw() because the app signs with it, so it can never be a handle.
// The tenancy and user OCIDs are plain() because they appear in signed request URLs (the tenancy is the default
// compartmentId, the user's OCID is the health check's path), and the signature covers the URL as sent. The
// fingerprint only travels inside the Authorization header's keyId, so it stays a handle that Executor fills in
// on requests to Oracle's hosts. A host pattern covers one level of subdomain, so each commercial region's
// iaas.<region>.oraclecloud.com and identity.<region>.oci.oraclecloud.com are listed beside *.oraclecloud.com.
const regions = [
  "af-casablanca-1", "af-johannesburg-1", "ap-batam-1", "ap-chuncheon-1", "ap-delhi-1", "ap-hyderabad-1",
  "ap-kulai-2", "ap-melbourne-1", "ap-mumbai-1", "ap-osaka-1", "ap-seoul-1", "ap-singapore-1", "ap-singapore-2",
  "ap-sydney-1", "ap-tokyo-1", "ca-montreal-1", "ca-toronto-1", "eu-amsterdam-1", "eu-frankfurt-1", "eu-madrid-1",
  "eu-madrid-3", "eu-marseille-1", "eu-milan-1", "eu-paris-1", "eu-stockholm-1", "eu-turin-1", "eu-zurich-1",
  "il-jerusalem-1", "me-abudhabi-1", "me-dubai-1", "me-jeddah-1", "me-riyadh-1", "mx-monterrey-1", "mx-queretaro-1",
  "sa-bogota-1", "sa-santiago-1", "sa-saopaulo-1", "sa-valparaiso-1", "sa-vinhedo-1", "uk-cardiff-1", "uk-london-1",
  "us-ashburn-1", "us-chicago-1", "us-phoenix-1", "us-saltlake-2", "us-sanjose-1",
];
const oracleCloudInfrastructure = defineProvider({
  name: "Oracle Cloud Infrastructure",
  hosts: [
    "*.oraclecloud.com",
    "*.identity.oraclecloud.com",
    ...regions.flatMap((r) => [`*.${r}.oraclecloud.com`, `*.${r}.oci.oraclecloud.com`]),
  ],
  auth: {
    apiKey: secrets({
      label: "API signing key",
      guide: `
        Use an API key of an OCI user whose policies allow the tools you need. In the OCI console, open
        **Profile > User settings > API keys**, add or pick a key and choose **View configuration file**: it shows
        every value below except the private key, which is the PEM file you downloaded or generated.
      `,
      fields: object({
        tenancyOcid: plain(string({ title: "Tenancy OCID", description: "Starts with `ocid1.tenancy.oc1..`", minLength: 1 })),
        userOcid: plain(string({ title: "User OCID", description: "Starts with `ocid1.user.oc1..`", minLength: 1 })),
        fingerprint: string({ title: "Key fingerprint", description: "Like `12:34:56:...:ef`.", minLength: 1 }),
        region: plain(string({ title: "Region", description: "Region identifier, such as `eu-frankfurt-1`.", minLength: 1 })),
        privateKey: raw(
          string({
            title: "Private key (PEM)",
            description:
              "The unencrypted PEM private key of that API key, from `-----BEGIN PRIVATE KEY-----` to the END line. The app reads it to sign each request.",
            minLength: 1,
          }),
        ),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    // Every user may read their own user record.
    const { data } = await ociRequest(account.fields, fetch, signal, {
      service: "identity",
      method: "GET",
      path: `/users/${account.fields.userOcid.trim()}`,
    });
    const user = data as { id: string; name?: string; email?: string };
    return {
      accountInfo: {
        externalId: user.id,
        ...(user.name ? { displayName: `${user.name} (${account.fields.region.trim()})` } : {}),
        ...(user.email ? { email: user.email } : {}),
      },
    };
  },
});

// The tenancy's default identity domain, from the IAM API's domain list, cached per account for a day.
async function defaultDomainOrigin(fields: OciCredentials, accountCache: AppCache): Promise<string> {
  return accountCache.get({
    key: ["default-identity-domain"],
    schema: string(),
    freshFor: "1 day",
    load: async ({ fetch: loaderFetch, signal: loaderSignal }) => {
      const { data } = await ociRequest(fields, loaderFetch, loaderSignal, {
        service: "identity",
        method: "GET",
        path: "/domains",
        query: { compartmentId: fields.tenancyOcid.trim(), lifecycleState: "ACTIVE" },
      });
      const domains = (data ?? []) as { type?: string; url: string }[];
      const domain = domains.find((d) => d.type === "DEFAULT") ?? domains[0];
      if (domain === undefined) throw new Error("The tenancy has no active identity domain this user can see.");
      return new URL(domain.url).origin;
    },
  });
}

export default defineApp(
  {
    user: {
      accounts: {
        oracleCloudIdentity: oracleCloudIdentity.many(),
        oracleCloudInfrastructure: oracleCloudInfrastructure.many(),
      },
    },
    icons,
  },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      {
        identity: router(
          await accountRouter(
            [...(user?.accounts.oracleCloudIdentity ?? []), ...(user?.accounts.oracleCloudInfrastructure ?? [])],
            async (account) => {
              if (account.method === "apiKey") {
                // The identity-domain API accepts OCI request signatures, so an API key reaches the tenancy's
                // default identity domain without a confidential application.
                const origin = await defaultDomainOrigin(account.fields, cache.forAccount(account));
                return withApprovals(
                  liveOpenapiRouter({
                    ...options,
                    allowedOrigin: origin,
                    baseUrl: origin,
                    cache,
                    fetch: signingFetch(account.fields, origin, fetch),
                    signal,
                    account,
                  }),
                  (tool) => (tool.kind === "mutation" ? always() : undefined),
                );
              }
              const origin = originOf(account.fields.domain);
              return withApprovals(
                liveOpenapiRouter({
                  ...options,
                  allowedOrigin: origin,
                  baseUrl: origin,
                  cache,
                  fetch: account.method === "clientCredentials" ? authorizedFetch(origin, account.fields, fetch) : fetch,
                  signal,
                  account,
                }),
                (tool) => (tool.kind === "mutation" ? always() : undefined),
              );
            },
            { signal },
          ),
          {
            title: "Identity domains",
            description:
              "Oracle Cloud Identity (IDCS and OCI IAM identity domains): users, groups, applications, app roles, identity providers, policies, MFA settings, audit events and the rest of the SCIM-based admin API.",
            instructions:
              "Search endpoints are POST .../.search (they only read, but as POSTs they ask for approval). What a call may do depends on the app roles granted to the confidential application (or token), or for an OCI API key on its user's roles in the tenancy's default identity domain. List endpoints paginate with startIndex and count. Oracle's document declares the Authorization header as a parameter of every operation: pass any value, such as \"-\"; the app replaces it with the account's credentials. Operations that declare a Content-Type header (creates, updates, searches and most gets by id) need it set to application/scim+json; deletes take none.",
          },
        ),
        infrastructure: router(
          await accountRouter(
            user?.accounts.oracleCloudInfrastructure ?? [],
            (account) => infrastructureRouter(account.fields, fetch, signal),
            { signal },
          ),
          {
            title: "Cloud infrastructure",
            description:
              "OCI tenancy resources through the Core Services and IAM APIs, signed with an API key: compartments, compute instances, VNICs and boot volumes.",
            instructions:
              "Calls run in the account's region. Resources are addressed by OCID: find a compartment with compartments.list({ name }), then list instances in it. Tag maps (freeformTags, definedTags) replace the whole existing map on update, so get the resource, merge, and send the full map with its etag as ifMatch. Writes ask for approval. Never run instances.action (STOP, RESET, ...) unless the user asked for that action on that instance.",
          },
        ),
      },
      {
        title: "Oracle Cloud",
        description:
          "Oracle Cloud identity domains (users, groups, applications, policies) and OCI infrastructure (compartments, compute instances, VNICs, boot volumes).",
        icons,
      },
    ),
  }),
);
