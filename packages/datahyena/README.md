# Datahyena

Company signals from [Datahyena](https://datahyena.com): funding rounds, acquisitions and mergers, executive moves, and hiring signals (leadership openings and fills, founding roles, team buildouts, hiring surges and freezes, new hiring countries, technology hiring), with company and investor records, a one-call company timeline, company hiring profiles and the workspace's watchlists. Datahyena's MCP server is mounted under `mcp` for every account, and its REST API under `api` for API-key accounts.

**Interface:** Datahyena's official remote MCP server at https://api.datahyena.com/mcp ([docs](https://datahyena.com/docs/mcp/); 13 tools, listed live), and Datahyena's official OpenAPI document at https://api.datahyena.com/v1/openapi.json, the one the [API reference](https://datahyena.com/docs/api-reference/) renders (10 tools, none skipped). MCP tools with `readOnlyHint` run without approval: the eight data tools, `list_watchlists` and `get_watchlist`. `create_watchlist`, `add_to_watchlist` and `remove_from_watchlist` ask first. The REST API is read-only, but its two bulk lookups (`POST /v1/companies/timeline` and `POST /v1/companies/hiring`) count as mutations, so they ask too.

## Auth

- **OAuth** (`oauth`, first): Datahyena's authorization server (`https://api.datahyena.com`), discovered from the MCP server's protected-resource metadata. It supports dynamic client registration, S256 PKCE and the token endpoint auth method `none`, so no OAuth app has to be created. Scopes come from the server's metadata: `read:funding`, `read:acquisitions`, `read:exec_moves`, `read:hiring`, `read:companies`, `read:investors`, `read:watchlists` and `write:watchlists`. On the consent screen the user signs in and picks the workspace the connection acts on. These tokens only work on the MCP server, so OAuth accounts get the `mcp` tools only. A connection can be revoked from the dashboard's MCP server page.
- **API key** (`apiKey`, labelled "API key"): create one in the dashboard under API keys (https://app.datahyena.com/keys). Keys start with `dh_live_`, act for the workspace that owns them with every scope, and follow the key's allowed IPs and expiry. The MCP server takes the key as `Authorization: Bearer` and the REST API as `X-API-Key` ([MCP docs](https://datahyena.com/docs/mcp/)), so API-key accounts get both `mcp` and `api` tools.

Health check: an MCP `initialize` sent with the account's credentials, for both methods. It is not `mcpHealth`, which also requires the server to refuse a request without credentials: Datahyena answers `initialize` and `tools/list` anonymously so directories can list it, so `mcpHealth` marks every account "Check failed". The server checks any token it is sent (a wrong or revoked one gets `401`, even on `initialize`), so this check still catches a bad account. It runs no tool and spends no credits.

## Known gaps

- Data tools spend one workspace credit per returned record (one per profile for `company_hiring`). A workspace out of credits gets an error on data tools; the health check does not spend credits and still passes. New workspaces start with 50 free credits.
- Watchlists are on the MCP server only; the REST API has no watchlist endpoints.
- Webhooks for new signals (Growth and Scale plans) are registered in the dashboard; this app cannot create them.
