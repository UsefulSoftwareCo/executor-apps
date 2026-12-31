# Amp

Start [Amp](https://ampcode.com) threads in orbs, send follow-up messages, read threads and their messages, and administer Amp workspaces: workspace threads, members, projects and their repositories, groups, entitlements, model provider (BYOK) keys and usage analytics. 55 tools, 22 of them mutations, which ask for approval.

**Interface:** OpenAPI from Amp's own description at https://ampcode.com/api/v2/openapi.json (docs: https://ampcode.com/api/external). Amp declares a required `Content-Type` header on every operation with a body; the app fills it in, so callers leave it out. Amp answers JSON errors as `{ "error": "<reason>" }` without declaring a shape the generated tools read, so the app tags those errors and the failed call reports Amp's reason. Some service failures (503) have no body, so they carry no reason.

## Auth

Amp's API takes two kinds of credential, and each operation accepts only some of them, so the app has two account slots. An account gets the tools that accept its kind of credential; the scopes you gave it still decide what each call may do.

- **Personal access token** (`amp`, provider "Amp"): create one in [Settings → Access Tokens](https://ampcode.com/settings/access-tokens), or for a service account in Workspace Settings → Service Accounts. It acts as its owner: threads it starts run in their orbs, with their access and Amp credits. Select **Write Threads** and **Read Threads** (`amp.api:threads:write`, `amp.api:threads.meta:read`, `amp.api:threads.contents:read`). It is the only credential that starts threads and posts messages. Sent as `Authorization: Bearer`.
- **Workspace application** (`workspace`, provider "Amp workspace application"): a workspace admin creates a **Machine to machine** application in Workspace Settings → External API Apps and picks its scopes. The app exchanges its client ID and secret at `https://auth.ampcode.com/oauth2/token` (client credentials, HTTP Basic) and requests no scopes, so Amp grants every scope the application was created with. Within those scopes it reads and manages the whole workspace. It cannot start threads.

They are two providers rather than two methods of one, so the connect page opens on the personal access token: it starts on a provider's first OAuth method, which here would be the workspace application. Health check for both: `GET https://ampcode.com/api/v2/actor`.

## Known gaps

- Amp's API has no scheduled threads, and this app adds none.
- Operations that accept only Sign in with Amp access tokens are left out (6, reported as `auth_method`): project get by ID and the five inference operations. Amp's docs say Sign in with Amp applications are not generally available.
- The 12 `api.groups.*` and `api.entitlements.*` tools need scopes Amp offers only to some workspaces (groups and entitlements are Amp Enterprise features). Elsewhere they return Amp's 403 "Missing required scopes".
- Workspaces with a required custom domain (`https://<workspace>.ampcode.app/api/v2`) are not supported; the app calls `https://ampcode.com/api/v2`.
