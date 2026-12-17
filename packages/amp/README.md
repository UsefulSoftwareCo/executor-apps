# Amp

Start [Amp](https://ampcode.com) threads in orbs, send follow-up messages, read threads and their messages, schedule recurring threads in any time zone, and administer Amp workspaces: workspace threads, members, projects and their repositories, groups, entitlements, model provider (BYOK) keys and usage analytics. 50 tools: 44 under `api` (15 of them mutations, which ask for approval), 5 under `scheduledRuns`, and `dispatchScheduledRuns`.

**Interface:** OpenAPI from Amp's own description at https://ampcode.com/api/v2/openapi.json (docs: https://ampcode.com/api/external). Amp declares a required `Content-Type` header on every operation with a body; the app fills it in, so callers leave it out. Amp answers every error as `{ "error": "<reason>" }` without declaring a shape the generated tools read, so the app tags those errors and every failed call reports Amp's reason.

## Auth

Amp's API takes two kinds of credential, and each operation accepts only some of them, so the app has two account slots. An account gets exactly the tools its credential can call.

- **Personal access token** (`amp`, provider "Amp"): create one in [Settings → Access Tokens](https://ampcode.com/settings/access-tokens), or for a service account in Workspace Settings → Service Accounts. It acts as its owner: threads it starts run in their orbs, with their access and Amp credits. Select **Write Threads** and **Read Threads** (`amp.api:threads:write`, `amp.api:threads.meta:read`, `amp.api:threads.contents:read`). It is the only credential that starts threads and posts messages. Sent as `Authorization: Bearer`.
- **Workspace application** (`workspace`, provider "Amp workspace application"): a workspace admin creates a **Machine to machine** application in Workspace Settings → External API Apps and picks its scopes. The app exchanges its client ID and secret at `https://auth.ampcode.com/oauth2/token` (client credentials, HTTP Basic) and requests no scopes, so Amp grants every scope the application was created with. It reads and manages the whole workspace and cannot start threads.

They are two providers rather than two methods of one, so the connect page opens on the personal access token: it starts on a provider's first OAuth method, which here would be the workspace application. Health check for both: `GET https://ampcode.com/api/v2/actor`.

## Scheduled runs

Amp's API has no scheduled threads, so the app keeps them. `scheduledRuns.create` stores either a thread request (`thread`, the body of `POST /api/v2/threads`) or a message for an existing thread (`target: { threadID, message }`), with a five-field cron and an IANA time zone, such as `0 2 * * MON` in `Europe/Berlin` for every Monday at 02:00, in the app's database, keyed by the token account that created it. The app's `dispatch` schedule calls `dispatchScheduledRuns` every minute as each member who enables it (Schedules tab), and does each run that came due since the last check, once: it starts the thread, or posts the message with a message ID derived from the run and its due time, which Amp treats as an idempotency key. Times missed while a run is paused, or more than a day ago, do not catch up; a failed start is recorded on the run as `lastError`, not retried. `create`, `runNow` and `remove` ask for approval. Executor's own schedules take a fixed cron and input from source, so they cannot hold each member's runs.

## Known gaps

- Operations that accept only Sign in with Amp access tokens are left out (10, reported as `auth_method`): the thread events stream, the experimental thread update and read/unread operations, project get by ID, and the five inference operations. Amp does not let anyone create Sign in with Amp applications yet.
- The 12 `api.groups.*` and `api.entitlements.*` tools need scopes Amp offers only to some workspaces (groups and entitlements are Amp Enterprise features). Elsewhere they return Amp's 403 "Missing required scopes".
- Workspaces with a required custom domain (`https://<workspace>.ampcode.app/api/v2`) are not supported; the app calls `https://ampcode.com/api/v2`.
