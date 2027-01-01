# SupaBird

[SupaBird](https://supabird.io) is your social media growth agent: find viral content, write posts in your own style, generate ideas, schedule and cross-post, manage posting slots and review results. SupaBird is a paid app with a free trial. SupaBird's MCP server is mounted under `mcp` for OAuth accounts, and its REST API under `api` for API-key accounts.

**Interface:** SupaBird's official remote MCP server at https://api.supabird.io/mcp ([docs](https://github.com/Farid18baku/supabird-mcp)), with tools listed live, and SupaBird's official OpenAPI document at https://api.supabird.io/v1/openapi.json. MCP tools without `readOnlyHint` ask for approval, and so does every REST mutation.

## Auth

- **OAuth** (`oauth`, first): SupaBird's authorization server (`https://api.supabird.io`), discovered from the MCP server's protected-resource metadata. Its metadata advertises dynamic client registration, S256 PKCE and the token endpoint auth method `none`, so no OAuth app has to be created. Scope: `mcp`, from the server's metadata. OAuth accounts get the `mcp` tools only. Health check: `mcpHealth`.
- **API key** (`apiKey`): create one in SupaBird (https://x.supabird.io) under **Profile → API & Apps**. It is shown once. Sent as `Authorization: Bearer`. API-key accounts get the `api` tools only. Health check: `GET /v1/me`.

## Known gaps

- A SupaBird account with a Pro plan or a running trial is needed. Posting and some research use the account's credits.
- The OpenAPI document also describes an OAuth flow for clients that SupaBird registers itself. This app does not use it.
- Sign-in and tool calls were not run with a real account.
