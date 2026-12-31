# Daytona

Daytona provides isolated cloud sandboxes for running code and agent workflows. It has two platforms, Daytona v2 (`api.daytona.com`) and the older Daytona v0 (`app.daytona.io`), which Daytona is shutting down for container sandboxes. A sandbox can only be used on the platform it was created on. This package covers both, with one API key:

- `v2.platform`: sandboxes, images, snapshots, volumes, secrets, registries and reservations on v2, and copying archived v0 sandboxes there (`migration`, 100 tools).
- `v2.toolbox`: files, processes, sessions, git and computer use inside a running v2 sandbox (90 tools). Every tool takes a required `sandboxId`.
- `platform`: the same for v0: sandboxes, snapshots, volumes, runners, regions, organizations and members, API keys, docker registries, audit logs and jobs (182 tools).
- `toolbox`: files, processes, git, LSP and computer use inside a running v0 sandbox (107 tools). Every tool takes a required `sandboxId`.

Both platforms answer 404 for a sandbox of the other one. The package adds to that answer where else to look.

Interface: OpenAPI, from the official descriptions.

- v2: https://www.daytona.com/docs/openapi.json (served at `https://api.daytona.com`) and https://www.daytona.com/docs/toolbox-openapi.json, listed at https://www.daytona.com/docs/api. The Toolbox description names no public server. The package uses `https://api.daytona.com/toolbox/{sandboxId}`, the `toolbox_url` that https://api.daytona.com/config publishes.
- v0: https://www.daytona.io/docs/openapi.json and https://www.daytona.io/docs/toolbox-openapi.json, listed at https://www.daytona.io/docs/en/tools/api/. The Platform description declares only `http://localhost:3000` as a server, so the package sets `baseUrl` to `https://app.daytona.io/api`; the Toolbox is at `https://proxy.app.daytona.io/toolbox/{sandboxId}`.

Mutations require approval.

Auth: API key, sent as `Authorization: Bearer <key>`. Create one at https://app.daytona.com/dashboard/keys. Daytona copies v0 keys to the organization's default project on v2, and keys of that project to v0 unless v0 is turned off for the key, so the same key normally works on both (https://www.daytona.com/docs/v0/upgrade-to-v2). A key of another project works on v2 only. An account connected before this package listed `api.daytona.com` may only send its key to v0; reconnect it with the same key to use v2.

Moving from v0: https://www.daytona.com/docs/migrate-from-v0. Only archived container sandboxes with a completed backup can be imported. They are imported one at a time, into the organization's default project, with a key of that project, and get a new ID. Volumes, secrets and webhooks do not move. Active container snapshots appear in that project as images; Daytona's own snapshots and those of Linux VMs and Windows do not.

Not offered:

- v2 operations that only take a dashboard sign-in or an organization key, such as members, billing and projects: a project API key cannot call them.
- v2's sandbox event stream, process attach and file watch, which are open connections rather than calls.
- v2's bulk upload, whose numbered form parts a tool's input cannot declare. `files.uploadFile` takes one file at a time.
- OAuth. Daytona's API-keys documentation does not mention it, and the only sign-in its v0 description declares is the dashboard's own (a localhost discovery URL). JWT login through the `daytona login` CLI cannot be completed inside Executor.
- The Analytics API. The v0 description's only scheme reads "JWT token or Admin API key", and nothing documents that a dashboard API key works there. The v0 Platform API serves sandbox logs, traces and metrics (`/sandbox/{sandboxId}/telemetry/...`) and the organization's usage overview with the API key. Mount it once a dashboard key is shown to work.

Known gaps: v0 operations that take an organization scope use the API key's own organization; the `X-Daytona-Organization-ID` header is not exposed. A v2 sandbox in an organization's own region, whose `toolbox_proxy_url` is not `https://api.daytona.com/toolbox`, is out of reach of `v2.toolbox`.
