# Hydrafetch

Read the public web with [Hydrafetch](https://hydrafetch.com): scrape a page to clean markdown, HTML, links or structured data, search the web and news, map and crawl sites, read many URLs in one batch, extract fields that match a schema, take screenshots and collect images, get a company's brand, logo and styleguide, look up companies, investors and open jobs, and watch pages, sites or searches with monitors. Hydrafetch's MCP server is mounted under `mcp` for every account, and its REST API under `api` for API-key accounts.

**Interface:** Hydrafetch's official remote MCP server at https://api.hydrafetch.com/mcp (29 tools, listed live; the catalogue is public at https://api.hydrafetch.com/mcp/tools), and Hydrafetch's official OpenAPI document at https://api.hydrafetch.com/openapi.json, the one [docs.hydrafetch.com](https://docs.hydrafetch.com) renders (45 tools, 27 of them mutations, none skipped). MCP tools with `readOnlyHint` run without approval: 21 of the 29. `crawl`, `batch`, `monitor_run`, `monitor_create`, `monitor_update`, `monitor_delete`, `screenshot` (it publishes the image at a public URL) and `feedback` ask first. Every REST mutation asks too, and most REST reads are `POST`, so the REST scrape, search and extract endpoints ask on every call.

## Auth

- **OAuth** (`oauth`, first): Hydrafetch's authorization server (`https://api.hydrafetch.com`), discovered from the MCP server's protected-resource metadata. It supports dynamic client registration, S256 PKCE and the token endpoint auth method `none`, so no OAuth app has to be created. Scopes: `web:scrape` and `web:extract`, from the server's metadata. On the consent screen the user signs in and picks the workspace the connection acts on. These tokens only work on the MCP server, so OAuth accounts get the `mcp` tools only. A connection can be revoked from the dashboard's MCP page.
- **API key** (`apiKey`, labelled "API key"): copy or create one in the dashboard (https://app.hydrafetch.com) under API Keys. Keys start with `hf_` and belong to one workspace. The MCP server takes the key as `Authorization: Bearer` and the REST API as `X-API-Key` ([authentication docs](https://docs.hydrafetch.com/authentication), [auth.md](https://hydrafetch.com/auth.md)), so API-key accounts get both `mcp` and `api` tools. A publishable key (`hf_pk_`) only serves logos and is refused here.

Health check: an MCP `initialize` sent with the account's credentials, for both methods. It is not `mcpHealth`, which also requires the server to refuse a request without credentials: Hydrafetch answers `initialize` and `tools/list` anonymously so directories can list it, so `mcpHealth` marks every account "Check failed". The server checks any token it is sent (a wrong or revoked one gets `401`, even on `initialize`), so this check still catches a bad account. It runs no tool and spends no credits.

## Known gaps

- Calls spend the workspace's credits (a scrape is 1 credit). A workspace out of credits gets `402` on paid tools; the health check does not spend credits and still passes. New workspaces start with 500 free credits for 30 days.
- `crawl` and `batch` are asynchronous: they return a job id to read with `crawl_status` or `batch_status`. Any other call that runs past about 50 seconds returns a job id for `job_status`, and monitor results are read with `monitor_changes`.
- The REST `scrape` operation is named `scrape.postWeb` by Executor's generator (its operationId is `scrape`, the same as its tag).
- No webhook receiver: crawl and batch webhooks need a URL of the user's own.
