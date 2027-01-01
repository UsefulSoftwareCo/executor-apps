# Jumpseat

Search airports and flights, track upcoming flights, check connections, review flight history and see travel shared by friends. You can also add flights, update personal flight details and import itineraries. Executor asks for approval unless Jumpseat marks a tool as read-only.

## Interface

Jumpseat's [official MCP connector](https://mcp.withjumpseat.com/) uses Streamable HTTP at `https://mcp.withjumpseat.com/mcp`. The app discovers tools from the server. The [Jumpseat mark](https://withjumpseat.com/icon.svg) is shown in black or white to match the background.

## Sign in

Sign in with an existing Jumpseat account and approve flight access. Executor discovers [Jumpseat's OAuth server](https://auth.withjumpseat.com/.well-known/oauth-authorization-server) and registers a public client with Executor's redirect URI automatically. It uses the authorization code flow with S256 PKCE. No client setup or API key is needed.

The [MCP resource](https://mcp.withjumpseat.com/.well-known/oauth-protected-resource/mcp) advertises `flights:read` for flight information and shared travel, and `flights:write` for adding and updating your flights. The account check initializes MCP and lists tools without running any.

## Limitations

- Private trips require separate `trips:read` or `trips:write` permissions at registration and consent. Discovery omits these scopes, so the app leaves out the five trip tools. Import itineraries without `trip_name`.
- Inbound aircraft tracking and gate predictions require Jumpseat World. Flight watches last only for the connected MCP session.
