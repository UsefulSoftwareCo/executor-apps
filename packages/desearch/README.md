# Desearch

Search the web and social platforms, extract pages, and find people and companies through [Desearch's official remote MCP server](https://www.desearch.ai/docs/guide/sdk/mcp) at `https://mcp.desearch.ai/mcp`. It uses Streamable HTTP. Executor requests approval for tools unless the server explicitly marks them read-only.

The server also has outreach tools: messages from the person's own accounts, campaigns, contact lists, and buying domains and mailboxes. This app leaves them out. It offers only the 19 search tools named in `index.ts`, so a tool the server adds later stays out until someone has looked at it.

## Auth

Create an API key in the [Desearch Console](https://console.desearch.ai/api-keys), then paste the key into the **API key** sign-in form in Executor. Executor uses Bearer authentication for MCP requests to `mcp.desearch.ai` and checks the key through the free balance endpoint at `api.desearch.ai` when MCP discovery is anonymous.

## Known gaps

- Calls spend the Desearch balance. Web searches and page reads cost a fraction of a cent to about a cent each and run without asking; searches for people and companies cost more and ask first.
- Desearch restricts OAuth redirect URIs to an allowlist. Use an API key to connect this catalog app.
- This app exposes the MCP tool surface. See the [Desearch API docs](https://www.desearch.ai/docs) for REST endpoints.

## Icon

The blue Desearch mark is supplied by Desearch.
