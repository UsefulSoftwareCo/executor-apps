# Publora

Schedule and publish social media posts on LinkedIn, X, Instagram, Threads, TikTok, YouTube, Facebook, Bluesky, Mastodon and Telegram with [Publora](https://publora.com): posts and threads, media uploads, connected channels and platform limits, post and profile statistics, LinkedIn comments, reactions, reshares and mentions, webhooks, post logs, and Agency workspaces with approvals. Publora's MCP server is mounted under `mcp` for every account, and its REST API under `api` for API-key accounts.

**Interface:** Publora's official remote MCP server at https://mcp.publora.com/mcp ([docs](https://docs.publora.com/mcp/client-setup)), with tools listed live (73 at the time of writing, 29 marked `readOnlyHint`), and Publora's official OpenAPI document at https://docs.publora.com/openapi.json (REST API at https://api.publora.com/api/v1). MCP tools without `readOnlyHint` ask for approval, and so does every REST mutation.

## Auth

- **OAuth** (`oauth`, first): Publora's authorization server (`https://mcp.publora.com/`), discovered from the MCP server's protected-resource metadata. It supports dynamic client registration, S256 PKCE and the token endpoint auth method `none`, so no OAuth app has to be created and no redirect URI has to be set: Executor registers its own client and redirect URI. It advertises no scopes. OAuth accounts get the `mcp` tools only, since the REST API takes API keys. Health check: `mcpHealth`.
- **API key** (`apiKey`): create one in Publora under **API** in the sidebar; keys start with `sk_`. Sent as `x-publora-key` to the REST API and as `Authorization: Bearer` to the MCP server, which accepts both, so API-key accounts get the `mcp` and `api` tools. Health check: `GET /api/v1/account-context`.

Every plan, the free Starter plan included, has API and MCP access ([pricing](https://publora.com/pricing)).

## Known gaps

- The `company/*` operations and the `company_*` MCP tools work only for Agency accounts (Publora's Agency plan, on request); other accounts get `403 AGENCY_CORE_ACCESS_DENIED`.
- Pinterest can be connected in Publora but not published to.
- Instagram, TikTok and YouTube posts need media before they can be scheduled.
