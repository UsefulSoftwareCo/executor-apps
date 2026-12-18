# gogcli

[gog](https://github.com/openclaw/gogcli), the Google Workspace CLI, through Xapids' gog gateway on fleet-2, where gog runs signed in to four Google accounts. Each tool runs one gog command with gog's own arguments and returns what gog printed. This release exposes all 637 of gog's commands, plus `gateway.health`.

**Interface:** hand-written tools generated from gog v0.49.0's `gog schema --json` by `scripts/gogcli-generate.ts`, which downloads the release, checks it against the release's `checksums.txt` and records the SHA-256 of the release and of the profile in `commands.ts`. Each tool posts to the gateway's API v2 (`POST /v2/run`, `GET /v2/health`) at `gog.xapids.com`. The gateway code lives in Xandru-Industries/agent-environments under `gog-wacli/gateway`. The app works only with that gateway, so it is not listed in `catalog/apps.json`.

**Auth:** a Cloudflare Access service token (`Service token`): its client ID and client secret go in the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, only to `gog.xapids.com`. The token is in 1Password as `CLOUDFLARE_XAPIDS_EXECUTOR_ACCESS_GOG_WACLI_GATEWAY_PRODUCTION_SERVICE_TOKEN`. The gateway's own answer to a refused token, 401 or 403 `caller_not_allowed`, asks Executor to reconnect the account.

**Approval:** gog's 120 reads, the commands gog's own `safety-profiles/readonly.yaml` allows, are queries and run at once. The other 517 commands are writes: each is a mutation with `approval: always()`, so it runs only once Executor approves the call, and nothing reaches the gateway before then. `auth` and `config` writes, such as `auth credentials set` or `config set`, are ordinary writes with the same approval, though they change gog's state on fleet-2 for all four accounts; preview them with `dryRun`. The connection's approval mode decides who approves: Automatic approves at once in the name of the connection's owner, Model lets the agent accept, Browser asks a person on Executor's approval page, and Native asks in the MCP client's own prompt. Amp's `/mcp` sign-in uses Automatic, where approval records who ran a write but holds nothing.

**Writes that time out:** a write can finish after its call fails. Each write's description and the app's instructions tell agents to tag what they create with gog's own markers (`--private-prop` on Calendar events, `--custom` on contacts, `--label` on imported mail, a unique name on Drive files) and to search for the tag or name before retrying.

**What the app adds to gog.** Nothing else:

1. `--json` is on unless the call passes `json: false`.
2. Each tool is a read or a write, from gog's `readonly.yaml` read the way gog's own parser reads it. A command the profile doesn't name is a write, as in a baked gog binary.
3. Files gog leaves in the run's folder come back in `files` as content blocks, typed from their first bytes, then their extension.
4. Transport inputs beside gog's arguments: `files` (at most 20 `{ name, contentBase64 }`), `stdin` or `stdinBase64`, and `timeoutSeconds` (1 to 300, default 60). `background` and `keepStdinOpen` come later.
5. Gateway tools: `gateway.health`, which adds the gog release the app was built from and `sameGogVersion`. The job tools come later.
6. Tool names are gog's command path with hyphens turned into camelCase: `gog sheets delete-dimension` is `sheets.deleteDimension`.
7. `account` always means gog's `--account`. A positional or flag whose name a global flag or transport input already has gets `Arg` or `Flag` appended: AdSense's `account` positional is `accountArg`, `auth credentials remove`'s `client` is `clientArg`, and `mcp`'s `--timeout-seconds` is `timeoutSecondsFlag`.
8. `mcp`, `drive.changes.serve` and `gmail.settings.watch.serve` will always start as background jobs.

Flags are passed as `--name=value`, and positionals after `--`, so a value such as Gmail's `-label:inbox` is never read as a flag. Only `account` and `json` carry gog's help on every tool; the app's instructions list the other global flags once.

**Results:** every finished run returns `{ exitCode, result, stderr, files, stdoutTruncated, filesTruncated }`, whatever gog's exit code. `result` is gog's stdout, parsed when it is JSON, and text when it isn't or was cut off at the gateway's 4 MiB. A tool fails only when the gateway refuses the run, such as 429 when the shared limit of 120 calls a minute is used up, or 504 when the run passes `timeoutSeconds`.

**Files:** every run gets its own folder on fleet-2, gog's working folder, deleted when the run ends. Uploads in `files` land there under their plain names, and an agent gives gog that name as the path, such as `drive.upload({ account: "av", localPath: "q4.pdf", files: [{ name: "q4.pdf", contentBase64 }] })`. Every file gog leaves in the folder, except an upload it left unchanged, comes back in `files` as `{ name, size, content }`. Gmail attachments arrive as `.bin`, so the type comes from the file's first bytes (PDF, PNG, JPEG, GIF, WebP, zip), then its extension, else `application/octet-stream`. PNG, JPEG, GIF and WebP become image blocks; anything else becomes a resource block at `gog:///files/<name>`.

gog's default download folders on fleet-2, under its config folder, are not writable, so a download must name a folder in the run: always pass `out: "./"` (or a relative file name) to `gmail.attachment`, `drive.download`, `download`, `docs.export`, `sheets.export`, `slides.export`, `photos.download` and `photos.picker.download`, and `outDir: "./"` to `gmail.thread.get` and `gmail.thread.attachments`, whose default, the working folder, works too. Each of those tools says so after gog's help. A download without it fails with gog's own write error and leaves nothing on fleet-2. `gmail.drafts.get` with `download` always writes to the config folder and has no flag to change it, so its description points to `gmail.attachment`. `scripts/gogcli-generate.ts` marks these commands from a list, and `commands.test.ts` fails when a gog release adds a flag whose help names the config folder.

**Regenerating:** `bun scripts/gogcli-generate.ts 0.49.0` on linux x64 rewrites `commands.ts`; a rerun on the same release changes nothing.

**Icon:** gog's own mark, the four-square favicon its docs site generates (`faviconSvg()` in gogcli's `scripts/docs-site-assets.mjs`), passed through svgo. gog has no other logo.

**Known gaps:** background jobs are not exposed yet. Many of gog's services are closed to the four accounts (scopes not granted, APIs not enabled, or Workspace-only); those calls return Google's or gog's own error in the envelope.
