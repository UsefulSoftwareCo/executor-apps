# PlanetScale

Run SQL, inspect branch schemas, search documentation and investigate query performance through PlanetScale's hosted MCP server, mounted under `mcp`. Manage organizations, databases, branches, deploy requests, backups, passwords and workflows through the REST API, mounted under `api`.

**Interface:** PlanetScale's official remote MCP server at https://mcp.pscale.dev/mcp/planetscale (docs at https://planetscale.com/docs/mcp-server), and its official OpenAPI document, https://planetscale.com/docs/openapi.yaml (API base `https://api.planetscale.com/v1`). MCP tools are listed live; every tool without `readOnlyHint` asks for approval. Every REST mutation asks for approval.

## Auth

- **OAuth** (`oauth2`): PlanetScale's authorization server, discovered from the MCP server's protected-resource metadata. It supports dynamic client registration and Client ID Metadata Documents, so no OAuth application has to be created. The MCP server advertises no scopes, so none are requested: you choose the organizations and permissions on PlanetScale's consent screen. PlanetScale's access tokens are not bound to one server, so OAuth accounts get both the `mcp` and `api` tools. Health check: connects to the MCP server and lists its tools.
- **Service token** (`token`): create one under Organization settings > Service tokens in the PlanetScale dashboard, grant it the database and organization permissions you need, then paste `SERVICE_TOKEN_ID:SERVICE_TOKEN` as a single value. It is sent verbatim as the `Authorization` header. Service-token accounts get the `api` tools only. Health check: lists organizations, and fails when the token can access none.

Accounts connected before the MCP server was added, with either method, no longer fit this app and must be connected again. The earlier OAuth method requested a fixed list of scopes.

REST tools moved under `api` when the MCP server was added: `tools.planetscale.regions.listPublicRegions` is now `tools.planetscale.api.regions.listPublicRegions`. Update saved calls.

## Known gaps

- No scopes are requested, so an OAuth account holds whatever is granted on PlanetScale's consent screen, which can include billing and organization administration. Mutations still ask for approval.
- Each tool fails when the account lacks the permission for that call. A service token has the permissions it was given.
- SQL through the MCP server also depends on the organization's MCP query access setting, which applies when the account is authorized.
- Service tokens cannot reach the MCP server from this app. The server takes the token secret alone as a bearer token, and this app stores the combined `SERVICE_TOKEN_ID:SERVICE_TOKEN` value the REST API takes.
- Insights Agent runs started through the MCP server are billed to the organization and can open pull requests.
