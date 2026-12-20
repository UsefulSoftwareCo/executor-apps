---
name: gogcli
description: "Use before calling tools.gogcli: how the app runs gog (the Google Workspace CLI) on the gateway, which Google account to pass, how writes, files and long runs work, and where gog's own usage guidance lives."
---

# gogcli

Each `tools.gogcli.*` tool runs one gog command on the gog gateway, signed in to several Google accounts. The tool path is gog's command path in camelCase: `gog sheets delete-dimension` is `sheets.deleteDimension`. Inputs are gog's own positionals and flags under their gog names. For gog's own commands, flags and workflows, read gog's help in each tool's description, or `/skill:gog`.

## Pick the account

Pass `account` on every Google call, as an alias or an email; the gateway sets no default, and a call without it fails with gog's exit 2 "missing --account".

```js
const { result } = await tools.gogcli.auth.alias.list({})       // { aliases: { <alias>: <email>, … } }
await tools.gogcli.auth.list({})                                 // signed-in accounts, services, scopes
await tools.gogcli.gmail.search({ account: "<alias>", query: ["newer_than:7d"], max: 5 })
```

A gog field whose name `account` or another app field already holds gets `Arg` or `Flag` appended, such as AdSense's `accountArg`.

## Read the result

Every finished run returns `{ exitCode, result, stderr, files, stdoutTruncated, filesTruncated }`, whatever gog's exit code. Check `exitCode`: gog's own errors, such as a missing Google scope (exit 6), arrive here, not as a tool error. The app adds `--json` unless you pass `json: false`. A tool error means the gateway refused the run: 429 names the limit hit and carries `retryAfterSeconds`; 504 means the run passed `timeoutSeconds`.

## Writes

Reads, the commands gog's read-only profile allows, run at once. Every other command, `auth` and `config` included, waits for Executor's approval; the connection's approval mode decides who answers.

- Preview with `dryRun: true` anything that reaches people or shared state: sends, invitations, sharing, `auth`, `config`.
- Destructive commands need `force: true`, as at a terminal; `readonly: true` makes gog refuse any write.
- A write can finish after its call fails. Tag what you create (`privateProp` on Calendar events, `custom` on contacts, `label` on imported mail, a unique Drive name) and search for the tag before retrying.

## Files

Uploads go in `files: [{ name, contentBase64 }]` (at most 20); pass gog the plain name as the path, such as `localPath: "q4.pdf"`. For downloads, always pass `out: "./"` (or a relative file name), or `outDir: "./"` on the Gmail thread tools; the file comes back in `files` as an image or resource block. gog's default download folders on the gateway are not writable.

## Long runs

Executor ends a code execution after about 60 seconds and loses its results. Pass `background: true` for anything that may take longer, such as `drive.du` on a large Drive, and return the `jobId` from the execution before doing anything else: the gateway can't list jobs. Then use `gateway.jobs.read` (by byte offset), `gateway.jobs.stdin` (needs `keepStdinOpen: true` at start) and `gateway.jobs.stop` (`kill`, `remove`). `mcp`, `drive.changes.serve` and `gmail.settings.watch.serve` always start as jobs; the two serve commands receive nothing from outside the gateway.

## Check the gateway

`gateway.health` returns the gateway's state, the gog release this app was built from, and `sameGogVersion`. If it's false, some tools may not match the gateway's gog.
