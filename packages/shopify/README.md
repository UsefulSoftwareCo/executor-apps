# Shopify

Products, orders, customers, inventory, collections, discounts, fulfillment and the rest of a shop's Admin GraphQL API under `admin`, plus product search across Shopify stores under `catalog`. Every query and mutation field in the shop's schema becomes an `admin` tool; mutations ask for approval.

## Interface

- `admin`: Shopify Admin GraphQL API, version `2026-07`: `https://<shop>.myshopify.com/admin/api/2026-07/graphql.json` (<https://shopify.dev/docs/api/admin-graphql>). The schema is introspected live per shop, so tools match the connected shop and app scopes; check the count after connecting by listing the app's tools (search `shopify` in Executor). Shopify's legacy REST Admin API is not exposed; GraphQL covers it and is Shopify's primary API. These tools were at `tools.shopify.<operation>` before the Global Catalog was added; saved calls need the `admin.` prefix.
- `catalog`: Shopify Global Catalog MCP, `https://catalog.shopify.com/api/ucp/mcp` (<https://shopify.dev/docs/agents/catalog/global-catalog>). Three read-only tools, `search_catalog`, `lookup_catalog` and `get_product`, with Shopify's parameters vendored in `catalog-tools.ts`, and calls written in Effect (`catalog.ts`). Each call adds the required agent profile, Shopify's hosted sample `https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/valid-with-capabilities.json`. Results come back as Shopify sends them; keep product and checkout URLs unchanged, as [Shopify's catalog guidelines](https://shopify.dev/docs/agents/catalog) require.

## Auth

### Admin (`admin`)

- **Admin API access token** (`shpat_...`): a static token is only available from legacy custom apps created before 2026-01-01, which can still be managed in the shop admin under Settings, Apps and sales channels, Develop apps. Shopify no longer lets merchants create new legacy custom apps there; new custom apps are made in the Dev Dashboard (<https://dev.shopify.com>) and give a Client ID and Client Secret, not a `shpat_` token ([Shopify Help: custom apps](https://help.shopify.com/en/manual/apps/app-types/custom-apps)). Enter the shop (`<shop>` of `<shop>.myshopify.com`) and the token. The token is sent as the `X-Shopify-Access-Token` header to `*.myshopify.com` only.
- **Dev Dashboard client credentials cannot be used directly.** The Client ID and Secret must first be exchanged by you with `POST https://<shop>.myshopify.com/admin/oauth/access_token` (`grant_type=client_credentials`, `client_id`, `client_secret`). The resulting token expires after 24 hours (`expires_in` 86399) and must be re-minted and re-entered, and the grant only works for stores in the same Dev Dashboard organization (otherwise `shop_not_permitted`) ([client credentials grant](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant)).

Practical consequence: the most common current setup (Dev Dashboard app, 24-hour tokens) needs manual re-minting, so this package is practical mainly for legacy `shpat_` tokens or short-lived manual tokens.

### Global Catalog (`catalog`)

The `catalog` tools need no account. Shopify serves the Global Catalog anonymously, rate limited per IP address and shared with all other anonymous traffic, and says not to use that for production traffic ([Auth and rate limiting](https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting)). Shopify publishes no number for it; on 2026-12-16 one IP got about 5 requests per second, bursts of 15 to 18, then HTTP 429 with `Retry-After: 1`.

- **Catalog API key** (optional, a separate account): the client ID and secret of an agent identity from the Dev Dashboard (<https://dev.shopify.com>, Agents, Get an API key). Executor exchanges them at `https://api.shopify.com/auth/access_token` for a 60-minute token and renews it. With a key linked, catalog calls send its token and get the key's own limit, 5 requests per second by default. With several keys linked, the first one linked is used. A key that needs reconnecting also fails `admin` calls until it is reconnected or unlinked.

## Known gaps

- Global Catalog tools follow UCP `2026-08-25`; regenerate `catalog-tools.ts` (command at its top) when Shopify changes them. Buyer-linked personalized search, carts and checkout are not included.
- `admin` has no automatic token minting or refresh: OAuth (authorization code and client credentials) is not offered. Shopify's authorize and token endpoints are per-shop (`https://<shop>.myshopify.com/admin/oauth/...`), and the framework only accepts static endpoint URLs.
- Storefront, Customer Account and Partner APIs are not included.
- The pinned API version needs a bump as Shopify retires old versions.
