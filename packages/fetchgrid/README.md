# FetchGrid

Reads live public social media and ad intelligence through [FetchGrid](https://api.fetchgrid.cc): Instagram profiles, creator business contact emails, Reels `play_count` and hidden `save_count`, verified `"About this account"` country/region, posts, comments, followers, similar creators, LinkedIn companies & profiles, Facebook public pages, and Meta Ad Library creatives.

Interface: OpenAPI 3.1 at https://api.fetchgrid.cc/openapi.json (server https://api.fetchgrid.cc). FetchGrid also hosts a Streamable HTTP remote MCP server at `https://api.fetchgrid.cc/mcp` (official MCP Registry ID `cc.fetchgrid/instagram-reels-mcp`).

## Auth

Authenticate with an API key (`Authorization: Bearer <token>`). Claim a free evaluation key in 30 seconds at https://api.fetchgrid.cc/get-api-key or purchase non-expiring prepaid credit packs from $10 at https://api.fetchgrid.cc/prepaid. The connection health check calls `GET /v1/usage`, which is free (0 credits charged). Failed requests (`4xx`/`5xx`) cost 0 credits.
