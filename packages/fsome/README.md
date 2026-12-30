# FSOME

B2B data for agents: search and enrich human-verified contacts and companies, and read funding rounds, acquisitions, investments, leadership changes and company news.

**Interface:** FSOME's official remote MCP server at https://fsome.com/mcp ([docs](https://fsome.com/platform/mcp)). FSOME also publishes an OpenAPI document (https://fsome.com/api/v2/openapi.json). It is not used, because its searches are POST requests, which would each ask for approval, and the MCP server marks the same searches as read-only.

**Auth:** two methods.

- Sign in with FSOME: OAuth with dynamic client registration, so no OAuth app is needed.
- API key: create one in FSOME under My account, API keys (https://fsome.com/my-account#api-keys). It is sent as a bearer token.

**Known gaps:** every tool only reads. Records use the credits of the FSOME plan or the 7-day trial.
