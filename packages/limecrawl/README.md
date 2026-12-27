# Limecrawl

Reads public data with [Limecrawl](https://limecrawl.com): posts, comments, profiles, transcripts, ads and shop listings from TikTok, Instagram, YouTube, Reddit, X, Facebook, Threads, Pinterest and more. Limecrawl's MCP server is mounted under `mcp` for OAuth accounts, and its REST API under `api` for API-key accounts. Bundles Limecrawl's [agent skills](https://github.com/limecrawl/social-data-skills): research recipes such as finding viral outliers, vetting a creator or reading a brand's ads.

**Interface:** Limecrawl's official remote MCP server at https://api.limecrawl.com/mcp ([docs](https://limecrawl.com/mcp)), with tools listed live, and Limecrawl's official OpenAPI document at https://limecrawl.com/documentation/openapi.json (REST API at https://api.limecrawl.com). The MCP server has a few general tools that find, describe and call any data endpoint; the REST API gives one typed tool per endpoint. Every operation is a read of public data except cancelling a running request, which asks for approval. The MCP tool `call_endpoint` is not marked `readOnlyHint`, because a call spends credits; it only reads, so it runs without approval, like the same reads in the REST API.

## Auth

- **OAuth** (`oauth`, first): Limecrawl's authorization server (`https://limecrawl.com`), discovered from the MCP server's protected-resource metadata. It supports dynamic client registration, S256 PKCE and the token endpoint auth method `none`, so no OAuth app has to be created. Scope: `mcp`. These tokens only work on the MCP server, so OAuth accounts get the `mcp` tools only. Health check: `mcpHealth`.
- **API key** (`apiKey`): create one at https://limecrawl.com/keys. New accounts get 100 free credits with no card. Sent as `x-api-key`. API-key accounts get the `api` tools. Health check: the API has no account endpoint, so it reads a job that does not exist, which is free: a valid key gets `404`, any other key `401`.

Each call costs the credits stated in its description. Failed calls cost nothing.

## Known gaps

- A slow call answers `202` with a `job_id` and no data. Read the job, for free, until it has succeeded.
- Only public data: nothing that needs a login on the source platform.
