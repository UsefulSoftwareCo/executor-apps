# Groundsocial

Reads public social and web data through the Groundsocial API: posts, comments, profiles, communities and search results from Reddit, X, TikTok, Instagram, YouTube, LinkedIn, Threads, Bluesky, Hacker News, app stores, Google Search and about 70 more platforms. Responses keep each platform's own JSON shape.

Interface: OpenAPI, the vendor's official document at https://groundsocial.dev/openapi.json (server https://api.groundsocial.dev). The vendor also publishes an official remote MCP server at https://api.groundsocial.dev/mcp (docs: https://groundsocial.dev/docs/mcp). The OpenAPI document was chosen because it covers every REST operation with typed parameters, while the MCP server exposes them through a smaller set of tools. Most operations are GET reads of public data. The POST and DELETE operations (batch reads, web crawls, buying credits, and actions on a LinkedIn account the user has connected, such as sending a message) are treated as mutations and require approval. Dashboard operations that only accept a session token (`/v1/me`, key management) are skipped because an API key cannot call them.

## Auth

The REST API accepts an API key as `Authorization: Bearer <key>` (also as the `x-api-key` header). Create a key at https://groundsocial.dev/app/sign-in?new=1; new accounts get 100 free credits with no card. Calls are paid in credits (most reads cost 1; failed calls are refunded). The connection health check calls `GET /v1/account`, which is free.

## Known gaps

The data is public and logged-out, except the optional LinkedIn account operations, which act on a LinkedIn session the user connects in the Groundsocial dashboard. Some endpoints are marked beta, and a few X endpoints (search, full replies, followers) answer 503 until they are switched on.
