# MartLLM

Make videos, pictures, music, speech and 3D models with [MartLLM](https://martllm.com/?ref=agent:executor-apps) from one prepaid balance. An agent finds a model and its price, gets a quote for the exact request, starts the job and waits for the file. It also covers editing pictures, turning a picture into a video, uploads and the account's library of finished files.

**Interface:** MartLLM's official remote MCP server at https://api.martllm.com/mcp/connect ([docs](https://martllm.com/docs/mcp)), Streamable HTTP, with tools listed live. Tools without `readOnlyHint` ask for approval. On MartLLM's server only the tools that read (models, prices, quotes, jobs, the library and the balance) carry it, so every tool that starts paid work asks first.

## Auth

- **OAuth** (`oauth`, first): MartLLM's authorization server (`https://api.martllm.com`), discovered from the MCP server's protected-resource metadata. It supports dynamic client registration, S256 PKCE, the scope `mcp` and the token endpoint auth method `none`, so no OAuth app has to be created. The person signs in on martllm.com and approves the app; the access token is an API key on their account, listed on their Apps page where they can disconnect it.
- **API key** (`apiKey`): create one at https://martllm.com/dashboard/keys. New keys start with `mart_`, older ones with `ull_`. Sent as `Authorization: Bearer`. A key can have its own spending limit and daily cap; a call over it is refused and nothing is charged.

Health check for both: `mcpHealth`.

## Known gaps

- Every job is paid from the account's prepaid balance, at the price `quote` returns. A failed request costs nothing.
- The server issues no refresh token: the access token does not expire, and stays valid until the person disconnects the app on MartLLM.
- MartLLM's REST API (OpenAI-compatible `/v1`) is not mounted: the MCP server covers the same media work under both sign-in methods.
- The signed-in tool list needs a MartLLM account, so it was not loaded here. The keyless server at https://api.martllm.com/mcp/public answers `tools/list` with `list_models`, `get_model` and `quote`.
