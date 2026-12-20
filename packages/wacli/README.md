# wacli

[wacli](https://github.com/steipete/wacli), the WhatsApp CLI, through Xapids' wacli gateway on fleet-2, where wacli runs paired to the WhatsApp accounts `alex`, `av` and `ixandru`. Each of wacli 0.28.0's 116 commands is one tool, named by its command path (`send.text`, `groups.invite.link.get`). `auth` and `sync` run themselves and also have subcommands, so they are `auth.auth` and `sync.sync`. `gateway.health` returns the gateway's health answer with the wacli release this app was generated from (`app.wacli_version`), and `gateway.jobs.read`, `stdin` and `stop` drive background jobs.

**Interface:** hand-written tools generated from wacli's `--help` by `scripts/wacli-generate.ts`. It downloads the linux amd64 release from [steipete/wacli](https://github.com/steipete/wacli/releases), checks it against the release's `checksums.txt`, and stores each command's help up to `Global Flags:` in `commands.ts`. The app reads each command's flags from that text when it loads. Flags that `contacts alias` and `contacts tags` declare for their subcommands appear under wacli's `Global Flags:`, so the generator moves them into `Flags:`. Each tool calls the gateway's API v2 at `wacli.xapids.com`: `POST /v2/run`, `POST /v2/jobs` and `/v2/jobs/<id>` for background jobs, and `GET /v2/health`. The gateway code lives in Xandru-Industries/agent-environments, `self-hosted-services/gog-wacli/`.

**Auth:** one app account, linked once for every caller: a Cloudflare Access service token (`Service token`). Its client ID and client secret go in the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, only to `wacli.xapids.com`. The wacli app has a token of its own, in 1Password as `CLOUDFLARE_XAPIDS_EXECUTOR_WACLI_ACCESS_WACLI_GATEWAY_PRODUCTION_SERVICE_TOKEN`.

**Inputs:** a tool call is the command line. Each of the command's flags is an input under wacli's kebab-case name (`has-media`, `read-only`), and so are wacli's 8 global flags (`account`, `events`, `full`, `json`, `lock-wait`, `read-only`, `store`, `timeout`). Positionals go in `args`. The app sets nothing by default: no `--json`, no account, no `--read-only`, no timeout. The shared footer tells agents to always pass `account`, a name from `accounts list`: without it wacli uses the gateway's default store (alex today), and a phone number or label is not an account name. Beside wacli's flags, `files` uploads files by plain name, `stdin_b64` feeds stdin, and `timeout_s` sets the gateway's limit (1 to 300 s, default 60).

The rule for each flag: `true` is `--name`; `false` leaves the flag off, except for the two switches wacli turns on by default (`sync --follow`, `groups prune --left-only`), which get `--name=false`; an array repeats `--name=<item>`; anything else is `--name=<value>`. Own flags come in help order, then global flags, then `--` and `args` when there are any.

**Results:** the gateway's body, unchanged, for every exit code: `request_id`, `exit_code`, `stdout`, `stdout_truncated` (past 4 MiB), `stderr`, `files` (base64), `files_truncated` and `duration_ms`, plus `sync_paused_ms` when the gateway paused the account's sync. A non-zero exit is a successful call, with wacli's error in `stderr`.

**Failures:** each failed call shows whether the command ran.

| Answer | The call fails with | Did it run? |
| --- | --- | --- |
| The gateway's own JSON refusal (`invalid_request`, `rate_limited`, `not_found`, `tool_unavailable`, …) | `GatewayRefused` with the gateway's code, status and text | no, except `tool_unavailable` after a long wait |
| 401 from Access or the gateway, or the gateway's 403 `caller_not_allowed` | provider error `unauthorized` or `forbidden`; Executor offers to reconnect | no |
| 504 or 524 from Cloudflare, past `timeout_s` or Cloudflare's 125 s | provider error `unavailable` with `upstream.code` `timeout` and the hint "the command may have run or may still be running; use a background job for long runs" | maybe |
| Any other answer that isn't the gateway's, or no answer | provider error `unavailable`, with the status, or with Executor's own message as `upstream.message` (code `unreachable`) | unknown |

Nothing is retried, 429 included.

**Queries and mutations:** a command is a query only when it runs under `--read-only` (the hand-kept list in `scripts/wacli-generate.ts`); every other command is a mutation. No tool asks for approval: wacli's own `--read-only`, `--allow-self`, `--account-wide` and `--confirm` are the only guards.

**Background jobs:** `background: true` on any command starts it as a job (`POST /v2/jobs`) and returns `{ request_id, job_id, started_at }` at once; `timeout_s` doesn't apply. Use it for runs over about 120 s, such as pairing with `auth.auth`. `keep_stdin_open: true` keeps the job's stdin open for commands that read it as they go. Three tools drive a job:

- `gateway.jobs.read` (query): its state and output from `stdout_offset` and `stderr_offset` (default 0); pass the returned `stdout_size` and `stderr_size` as the next offsets. `exit_code` is null while it runs, and `files` appear once it ends.
- `gateway.jobs.stdin`: writes `data_b64` to its stdin, and closes stdin with `close: true`.
- `gateway.jobs.stop`: sends TERM, or KILL with `signal: "KILL"`; `remove: true` drops the job and its output.

Up to 8 jobs run at once, a finished job's output stays for an hour, and a gateway restart loses every job. The gateway pauses an account's sync only for one-shot runs, so a background run on `alex`, `av` or `ixandru` fails at once on wacli's store lock. Pairing tests run as jobs with `store` set to a relative folder, which lives in the job's run folder and goes with it.

**Limits:** the gateway counts limits per caller, so this app has its own budget: 120 calls a minute with bursts of 20, and 4 calls open at once. Its runner also caps CLI processes at 12 for all callers, jobs included. A 429 `rate_limited` names the limit it hit in `limit` (`per_minute`, `in_flight` or `runner_busy`), and the call didn't run. Cloudflare cuts a response at 125 s.

**Descriptions:** each command tool's description is wacli's help up to `Global Flags:`, then one shared footer (`footer` in `index.ts`) with what the CLI wouldn't tell a person on fleet-2: what to pass, the shared limits, files, stdin and jobs, typical timings, the `sync health` blip after a store write, checking state after a failure, and wacli's own untrusted-content sentence. The router has no instructions.

**Skill:** the app's skill, `wacli`, is `skills/wacli/SKILL.md` (the call shape, the account rule, reads and writes, results, files and jobs) followed by wacli's own skill. agent-environments' sync keeps wacli's skill from openclaw/wacli, with its overlays, in `.generated/executor-app-skills/wacli/` on its `main`, and every skill read loads it from there through `githubSkills` (`upstream-skill.ts`), so a change upstream reaches the app with no deploy, within about 5 minutes of reaching `main`. The app drops what only applies to a local wacli: store paths and SQLite checks, sync's terminal output, and the repository and release work, each named in `index.ts`; a cut that no longer matches lets that text through. Reading the private repository takes the app's `github` requirement, an account of the GitHub provider that Executor's GitHub and Global Skills apps use, with read access to Xandru-Industries/agent-environments. When the read fails, the skill serves the app's own part with a note. The package pins `apps` 0.0.1-beta.153, whose `githubSkills` loads a skill whose frontmatter nests metadata.

**Regenerating:** `bun scripts/wacli-generate.ts 0.28.0` on linux x64 rewrites `commands.ts`; a rerun on the same release changes nothing. A new wacli release also means checking again that wacli takes the store lock before it sends, so the gateway's lock retry can't repeat a send, and rechecking the query list with `read-only: true` on each account.

**Checking:** `scripts/check.sh wacli` against a local `executor@2.0.0-beta.94` (`executor serve`).

**Icon:** wacli's own mark, `https://wacli.sh/favicon.svg`, passed through svgo. The wacli repository has no logo file.

**Live check (18 Dec 2026, wacli 0.28.0, gateway API v2):** 113 of the 116 commands ran through Executor on throwaway objects. The 31 queries ran under `read-only` on `alex`, `av` and `ixandru`. All other commands were tested by kind: local writes, then sends from `ixandru` to its own throwaway group, then sends to `alex` and `av`, then profile and contact changes, and finally a status update and a channel. Each was undone, revoked, removed or left. Pairing ran as a job on a throwaway store.

**Known gaps:**

- Background runs on the three real accounts hit the store lock (see above).
- WhatsApp refuses some actions from a linked device. `profile.set-about` gets "graphql error: 400 Bad Request (CRITICAL)" for any text. `groups.create` with `community` gets 400 bad-request, so `groups.community.link` and `unlink` are untested. `send.select` answers a button or list message, which only another sender can create.
- `accounts.add` puts the new account's store in wacli's accounts folder, whatever `store` says, and `accounts.remove` leaves that folder behind.
- The app is private and not in `catalog/apps.json`.
