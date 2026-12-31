# Rizamo

Create, schedule and publish social media posts, read their analytics, and answer comments, messages and reviews with [Rizamo](https://rizamo.com), on Instagram, Facebook, TikTok, Threads, LinkedIn, YouTube, Google Business Profile, Pinterest, X, Bluesky, Telegram, Discord, Mastodon and Slack. It also covers media, posting queues, short links and comment automations.

**Interface:** Rizamo's official remote MCP server at https://mcp.rizamo.com/mcp ([docs](https://docs.rizamo.com/connect-an-agent)), with tools listed live. Tools without `readOnlyHint` ask for approval, and so do `get_connect_link`, `refresh_post_metrics`, `search_x_posts` and `send_feedback`, whatever the server says about them.

## Auth

- **OAuth** (`oauth`, first): Rizamo's authorization server (`https://app.rizamo.com/api/auth`), discovered from the MCP server's protected-resource metadata. It supports client ID metadata documents, dynamic client registration, S256 PKCE and the token endpoint auth method `none`, so no OAuth app has to be created. On the consent screen the person picks the profiles Executor can reach, or read only.
- **API key** (`apiKey`): create one in Rizamo under **Developers** (https://app.rizamo.com/developers). Keys start with `rz_live_`, are shown once, and can be limited to some profiles and scopes. Sent as `Authorization: Bearer`.

Health check for both: `mcpHealth`.

## Known gaps

- The REST API ([OpenAPI document](https://docs.rizamo.com/openapi.json)) is not mounted: the MCP server covers the same work under both sign-in methods. Creating profiles, custom fields and webhooks is only in the REST API and the web app.
- Rizamo is free for 2 social accounts. On a paid plan, each account connected after that is charged to the card on file, and asking for its connect link agrees to that. On X, posts, replies, searches and refreshing a post's numbers are paid from a prepaid balance ([prices](https://docs.rizamo.com/balance)). `get_billing` shows the account prices and the balance.
- `send_feedback` sends its report to Rizamo with the team's ID and the agent's name.
- The tool list and its read-only marks need a Rizamo account, so they were not checked here.
