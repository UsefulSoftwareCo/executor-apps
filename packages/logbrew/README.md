# LogBrew

Production errors from LogBrew, for agents: issues with their stack traces, logs, traces and the release that shipped them, plus metrics, product analytics, releases and projects. The server lists 40 tools; 28 only read. The other 12 (resolve, reopen, assign, unassign, archive or reprioritize an issue, create a project, create or revoke a key, load or remove sample data, send a test event) ask for approval.

## Interface

LogBrew's official remote MCP server, `https://logbrew.co/mcp` ([docs](https://docs.logbrew.co/guides/mcp)). Probe verdict: `anonymous`, because `initialize` and `tools/list` answer without a token so clients can show the tools before sign-in. Every tool call needs a token and returns 401 without one.

## Auth

- **OAuth** (`oauth`): discovered from the server's protected-resource metadata (authorization server `https://logbrew.co`, scopes `read` and `write`). The authorization server advertises dynamic client registration (`/oauth/register`), Client ID Metadata Documents, S256 PKCE and refresh tokens, so Executor registers its own client and the user needs no OAuth app.

Health check: `mcpHealth` (initialize and list tools with the account's credentials).

## Known gaps

- Not deployed to a local Executor: `scripts/check.sh` passed the package checks and the typecheck, but this machine has no `executor` CLI for the deploy step.
- Events cannot be sent through these tools: LogBrew SDKs send errors, logs and traces.

## Icon

LogBrew's mark, from its official brand assets.
