# Factory

Run [Factory](https://factory.ai)'s Droid in the cloud and manage the rest of a Factory organization:
sessions, computers, environments, automations, AutoWiki, agent profiles, service accounts, the
organization's members, limits and secrets, analytics and readiness reports.

## Interface

Every operation in Factory's public OpenAPI document,
<https://api.factory.ai/api/v0/openapi.json>, is a tool under `api.` (150 today). The app fetches
the document itself, caches it for an hour, and rewrites every error response to one
`FactoryRefusal` shape, so a refused call reads `FactoryRefusal (HTTP 402): Factory answered 402
http_402: The audit log requires an enterprise plan` instead of a bare status. Writes ask for
approval; reads, including the read-only POSTs `searchSessions`, `getAutomationHealth` and
`verifyActAsGrant`, don't.

## Auth

One API-key method takes any Factory API key:

- **Personal key:** create one at <https://app.factory.ai/settings/api-keys>; it starts with `fk-`.
- **Service-account key:** on Pro, creating an agent profile creates its service account, and you
  make keys for it under that profile. Business and Enterprise can also make standalone service
  accounts.

**Region** is `us` (the default; leave it blank) or `eu`. Only Enterprise organizations live in
Factory's EU region. With the wrong region Factory answers 451, and the refusal says which region
to reconnect with.

## Known gaps

- Running Droid on a local checkout (`droid exec`, the SDKs) needs a local `droid` process, which an
  Executor app can't start.
- The `relay.factory.ai` WebSocket is internal to the `droid` program and has no public protocol.
