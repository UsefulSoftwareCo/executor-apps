# gogcli

[gog](https://github.com/openclaw/gogcli), the Google Workspace CLI, through Xapids' gog gateway on fleet-2, where gog runs signed in to four Google accounts. Each tool runs one gog command with gog's own arguments and returns what gog printed. This release exposes all 637 of gog's commands, plus four gateway tools: `gateway.health` and `gateway.jobs.read`, `.stdin` and `.stop`.

**Interface:** hand-written tools generated from gog v0.49.0's `gog schema --json` by `scripts/gogcli-generate.ts`, which downloads the release, checks it against the release's `checksums.txt` and records the SHA-256 of the release and of the profile in `commands.ts`. Each tool calls the gateway's API v2 (`POST /v2/run`, `POST /v2/jobs` and `/v2/jobs/<id>`, `GET /v2/health`) at `gog.xapids.com`. The gateway code lives in Xandru-Industries/agent-environments under `self-hosted-services/gog-wacli/gateway`. The app works only with that gateway, so it is not listed in `catalog/apps.json`.

**Auth:** a Cloudflare Access service token (`Service token`): its client ID and client secret go in the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, only to `gog.xapids.com`. The token is in 1Password as `CLOUDFLARE_XAPIDS_EXECUTOR_GOGCLI_ACCESS_GOG_GATEWAY_PRODUCTION_SERVICE_TOKEN`. The gateway's own answer to a refused token, 401 or 403 `caller_not_allowed`, asks Executor to reconnect the account.

**Google accounts:** every call names its Google account in `account`, gog's `--account`, as an alias or an email. The gateway sets no default account, so a Google API command without one fails with gog's exit 2 "missing --account". `auth.alias.list` maps the aliases to emails and `auth.list` lists the signed-in accounts; the `account` field and the app's skill tell agents both.

**Approval:** gog's 120 reads, the commands gog's own `safety-profiles/readonly.yaml` allows, are queries and run at once. The other 517 commands are writes: each is a mutation with `approval: always()`, so it runs only once Executor approves the call, and nothing reaches the gateway before then. `auth` and `config` writes, such as `auth credentials set` or `config set`, are ordinary writes with the same approval, though they change gog's state on fleet-2 for all four accounts; preview them with `dryRun`. The connection's approval mode decides who approves: Automatic approves at once in the name of the connection's owner, Model lets the agent accept, Browser asks a person on Executor's approval page, and Native asks in the MCP client's own prompt. Amp's `/mcp` sign-in uses Automatic, where approval records who ran a write but holds nothing.

**Writes that time out:** a write can finish after its call fails. Each write's description and the app's skill tell agents to tag what they create with gog's own markers (`--private-prop` on Calendar events, `--custom` on contacts, `--label` on imported mail, a unique name on Drive files) and to search for the tag or name before retrying.

**What the app adds to gog.** Nothing else:

1. `--json` is on unless the call passes `json: false`.
2. Each tool is a read or a write, from gog's `readonly.yaml` read the way gog's own parser reads it. A command the profile doesn't name is a write, as in a baked gog binary.
3. Files gog leaves in the run's folder come back in `files` as content blocks, typed from their first bytes, then their extension.
4. Transport inputs beside gog's arguments: `files` (at most 20 `{ name, contentBase64 }`), `stdin` or `stdinBase64`, `timeoutSeconds` (1 to 300, default 60), `background` and `keepStdinOpen`.
5. Gateway tools: `gateway.health`, which adds the gog release the app was built from and `sameGogVersion`, and the job tools `gateway.jobs.read`, `gateway.jobs.stdin` and `gateway.jobs.stop`.
6. Tool names are gog's command path with hyphens turned into camelCase: `gog sheets delete-dimension` is `sheets.deleteDimension`.
7. `account` always means gog's `--account`. A positional or flag whose name a global flag or transport input already has gets `Arg` or `Flag` appended: AdSense's `account` positional is `accountArg`, `auth credentials remove`'s `client` is `clientArg`, and `mcp`'s `--timeout-seconds` is `timeoutSecondsFlag`.
8. `mcp`, `drive.changes.serve` and `gmail.settings.watch.serve` always start as background jobs.

Flags are passed as `--name=value`, and positionals after `--`, so a value such as Gmail's `-label:inbox` is never read as a flag. Only `account` and `json` carry gog's help on every tool; the app's instructions list the other global flags once.

**Results:** every finished run returns `{ exitCode, result, stderr, files, stdoutTruncated, filesTruncated }`, whatever gog's exit code. `result` is gog's stdout, parsed when it is JSON, and text when it isn't or was cut off at the gateway's 4 MiB. A tool fails only when the gateway refuses the run, such as 429 when one of the limits below is used up, or 504 when the run passes `timeoutSeconds`, whose message says to run it again with `background: true`. The tool reads the gateway's `{ error: { code, message } }` body only when it decodes, since Cloudflare replaces 502 and 504 bodies with its own text; another 5xx then shows its status alone. A 429 carries `retryAfterSeconds` from the `retry-after` header. The app sends each call once and never retries. The gateway counts limits per caller, and this app has its own service token: 120 calls a minute with bursts of 20, and 4 open at once; a 429's message names the limit it hit.

**Files:** every run gets its own folder on fleet-2, gog's working folder, deleted when the run ends. Uploads in `files` land there under their plain names, and an agent gives gog that name as the path, such as `drive.upload({ account: "av", localPath: "q4.pdf", files: [{ name: "q4.pdf", contentBase64 }] })`. Every file gog leaves in the folder, except an upload it left unchanged, comes back in `files` as `{ name, size, content }`. Gmail attachments arrive as `.bin`, so the type comes from the file's first bytes (PDF, PNG, JPEG, GIF, WebP, zip), then its extension, else `application/octet-stream`. PNG, JPEG, GIF and WebP become image blocks; anything else becomes a resource block at `gog:///files/<name>`.

gog's default download folders on fleet-2, under its config folder, are not writable, so a download must name a folder in the run: always pass `out: "./"` (or a relative file name) to `gmail.attachment`, `drive.download`, `download`, `docs.export`, `sheets.export`, `slides.export`, `photos.download` and `photos.picker.download`, and `outDir: "./"` to `gmail.thread.get` and `gmail.thread.attachments`, whose default, the working folder, works too. Each of those tools says so after gog's help. A download without it fails with gog's own write error and leaves nothing on fleet-2. `gmail.drafts.get` with `download` always writes to the config folder and has no flag to change it, so its description points to `gmail.attachment`. `scripts/gogcli-generate.ts` marks these commands from a list, and `commands.test.ts` fails when a gog release adds a flag whose help names the config folder.

**Jobs:** three time limits stack. Executor ends a code execution after about 60 seconds and loses every result in it, Cloudflare gives up after 125 seconds, and the gateway kills a run at `timeoutSeconds` (default 60, at most 300). So any tool takes `background: true` for a run that may take more than about 50 seconds, such as `drive.du` on a large Drive, and returns `{ jobId, startedAt }` at once through `POST /v2/jobs`. The three servers always start this way. `gateway.jobs.read` returns the job's state in camelCase, with stdout and stderr as text from byte offsets (at most 4 MiB a read, 16 MiB kept per stream), and once the job has ended its `files` as in a run. `gateway.jobs.stdin` writes to a job started with `keepStdinOpen: true`, which is how an agent drives `gog mcp` with one JSON-RPC message per line, and closes stdin. `gateway.jobs.stop` stops a job with SIGTERM, or SIGKILL with `kill`, and deletes it with `remove`. Writing to stdin and stopping are writes, behind approval like gog's own. The gateway can't list jobs, so a lost job ID can't be found again; the `background` field, the job tools and the skill all tell agents to return the ID from the code execution first. `drive.changes.serve` and `gmail.settings.watch.serve` run, but they listen on the gateway's host, which nothing outside it can reach, so they receive nothing; their descriptions say so.

**Skill:** the app's skill, `gogcli`, is `skills/gogcli/SKILL.md` (the account rule, results, writes, files and jobs) followed by gog's own skill. Each gog tool's description points to it after gog's help and usage, and the router's `instructions`, which publish as the generated `tools` skill, only point to it and list gog's global flags. agent-environments' sync keeps gog's skill from openclaw/gogcli, with its overlays, in `.generated/executor-app-skills/gog/` on its `main`, and every skill read loads it from there through `githubSkills` (`upstream-skill.ts`), so a change upstream reaches the app with no deploy, within about 5 minutes of reaching `main`. The app drops what only applies to a local gog: the Auth section, keyring setup and the repository's docs and paths, each named in `index.ts`; a cut that no longer matches lets that text through. Reading the private repository takes the app's `github` requirement, an account of the GitHub provider that Executor's GitHub and Global Skills apps use, with read access to Xandru-Industries/agent-environments. When the read fails, the skill serves the app's own part with a note. The package pins `apps` 0.0.1-beta.153, whose `githubSkills` loads a skill whose frontmatter nests metadata.

**Regenerating:** `bun scripts/gogcli-generate.ts 0.49.0` on linux x64 rewrites `commands.ts`; a rerun on the same release changes nothing.

**Icon:** gog's own mark, the four-square favicon its docs site generates (`faviconSvg()` in gogcli's `scripts/docs-site-assets.mjs`), passed through svgo. gog has no other logo.

**Services:** every service stays exposed, including the ones the accounts can't reach; a refused call returns Google's or gog's own error in the envelope. This is what each account reached in the live check of 18 December 2026, which ran every read on all four accounts, every write on `av`, and the Drive, Docs, Sheets, Slides and Gmail lifecycle on the other three. "No scope" means the account's token lacks the Google scope (exit 6), so the fix is to sign the account in again with that service; a dash means the check didn't run that service's commands on the account, because gog counts all of them as writes.

| Service | `av` | `alex` | `ixandru` | `xapids` |
| --- | --- | --- | --- | --- |
| Gmail | works; permanent delete (`gmail.batch.delete`) needs the full Gmail scope, delegates need Workspace, `watch` and `track` aren't set up on the gateway | works | works | works |
| Drive | works; labels and activity: no scope | works | works | works |
| Docs, Sheets, Slides | work | work | work | work |
| Calendar | works; `users` and `team` need Workspace | no scope | no scope | no scope |
| Contacts | works; directory needs Workspace | no scope | no scope | no scope |
| People (`me`, `whoami`, `people.*`) | no scope | no scope | no scope | no scope |
| Tasks | no scope | no scope | no scope | no scope |
| Chat | needs Workspace | works (a Workspace account) | needs Workspace | needs Workspace |
| Groups | needs Workspace | needs a Workspace service account | needs Workspace | needs Workspace |
| Keep | needs a Workspace service account | needs a Workspace service account | needs a Workspace service account | needs a Workspace service account |
| Sites | `sites.list` and `sites.search` work; no site to read | same | same | same |
| Forms | the Forms API isn't enabled in the OAuth project | same | same | same |
| Apps Script | no scope; `appscript.run` also needs the Apps Script API enabled | no scope | no scope | no scope |
| Admin | needs Workspace with domain-wide delegation | — | — | — |
| Photos, YouTube, Classroom, Meet, Search Console, AdSense, Analytics | no scope | — | — | — |
| Maps | the gateway has no Maps API key | same | same | same |
| `auth`, `config`, `schema`, `version`, `time`, `status`, `open` | work | work | work | work |
| `api`, `mcp`, `completion` | work | — | — | — |

**Known gaps:** granting scopes, enabling APIs or adding keys is account setup on the gateway, outside this app.
