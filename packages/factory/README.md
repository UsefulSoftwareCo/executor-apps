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
`verifyActAsGrant`, don't. Where Factory's spec leaves out a rule an agent needs, such as
`createComputer` needing an environment or a `remoteUser`, the rule is added to the tool's
description.

17 tools are hand-written, beside `api`:

| Tools | What they do |
| --- | --- |
| `sessions.waitForTurn` | Waits up to 50 seconds for a turn started with `api.droid.executeDroidTurn` and returns Droid's replies. Call it again while `done` is false. |
| `automations.waitForRun`, `environments.waitForBuild`, `computers.waitUntilReady` | Wait the same way for an automation run, an environment build and a new computer. |
| `computers.uploadFile`, `computers.downloadFile` | Move a whole file of up to 4 MiB to or from a computer's workspace through Factory's presigned links. |
| `analytics.*` (9) | The analytics routes documented at <https://docs.factory.com/api-reference/analytics.md> but missing from the spec. `api.analytics` holds the two that are in it. |
| `readinessReports.listLegacyReports` | Factory App's own readiness-report route on `app.factory.ai`. |
| `automations.sendWebhook` | Posts a delivery to an automation's inbound webhook with its secret, as an outside sender would. |

## Auth

One API-key method takes any Factory API key:

- **Personal key:** create one at <https://app.factory.ai/settings/api-keys>; it starts with `fk-`.
- **Service-account key:** creating an agent profile creates its service account, and you make keys
  for it under that profile; this works on Pro. Standalone service accounts need Enterprise
  (Factory answers 402 "Service accounts require an enterprise plan" on Pro).

**Region** is `us` (the default; leave it blank) or `eu`. Only Enterprise organizations live in
Factory's EU region. With the wrong region Factory answers 451, and the refusal says which region
to reconnect with.

## Live results on Pro

Every tool was called through a deployed copy of this app on 19 December 2026, with an Owner's
personal key on Factory's Pro plan. Each write targeted an object the test created and then
deleted, set a value to what it already was, or changed a setting and then restored it.

| Result | Tools |
| --- | --- |
| Pass | 120 |
| Refused by Factory (plan, feature gate or deprecation) | 34 |
| Not testable, with reason | 9 |
| Not run: the write leaves a record Factory's API can't delete | 4 |
| **Total** | **167** |

| Group | Works on Pro | Refused or untestable on Pro |
| --- | --- | --- |
| Droid, Sessions (17) | All, including answering a permission prompt with `answerSessionElicitation` | — |
| Computers (19), Environments (13) | All | — |
| Wiki (11) | All | — |
| Automations (29, plus 2 hand-written) | Create, update, run, webhook, setup session, health, run stats and alerts, CI repositories, jobs and runs | Memory and skills (6): 404, selected organizations only. Edit session, Slack deliveries, run outcome, CI workflow pull request: see below. |
| Organization (22) | Users, groups, API keys, computer access, org computer secrets, global, group and user limits, enterprise controls and their history. Setting the global and per-user limits and org computer secrets, each restored after. | Audit log: Enterprise (402). Sign-in events, shared limits: 404. Group limits: 403, they map directory-synced groups. Computer access change: 409. Invite: Pro has one seat (409). |
| Service accounts (20) | 13, on the service account of the built-in Org Default agent profile | Standalone create: Enterprise (402). Access, owners, lock: 409, the profile owns its account. |
| Agent profiles (6) | List, get, update | Create, duplicate, delete: not run, see below |
| Machine templates (5) | — | Deprecated: 403 on every plan |
| Analytics (2, plus 9 hand-written) | — | Enterprise (403 `enterprise_required`) |
| Authentication (2), Health (1) | `whoami`, `getHealth` | Organization list: sign-in token only |
| Readiness (2, plus 1 hand-written) | Both lists | Single report: the account has none |

### Tools that did not pass

| Tool | Result | Reason |
| --- | --- | --- |
| `api.authentication.listUserOrganizations` | refused | 401 on every API key: it takes only a Factory sign-in token. Executor reports the 401 as rejected credentials, but the account keeps working. |
| `api.analytics.getAnalyticsTokens`, `api.analytics.listAnalyticsUsers` and the nine `analytics.*` tools | refused | 403 `enterprise_required`. Their answers are unverified: the output schemas come from Factory's docs. |
| `api.machineTemplates.*` (5) | refused | 403: Factory has deprecated machine templates in favour of environments. |
| `api.organization.listOrganizationAuditEvents` | refused | 402: the audit log requires an enterprise plan. |
| `api.organization.listOrganizationSignInEvents` | refused | 404 "Sign-in events API is unavailable". |
| `api.organization.getSharedUserLimits`, `setSharedUserLimits` | refused | 404 "Shared usage limits are not available". |
| `api.organization.setGroupLimits` | refused | 403 "Group usage limits are not enabled for this organization". |
| `api.organization.inviteUser` | refused | 409: the Pro plan supports one member, and it is used. |
| `api.organization.removeUser` | not testable | Pro can't have a second member to remove; an unknown address gets 404. |
| `api.organization.updateComputerAccess` | not testable | 409: Enterprise Controls must be saved once in Factory's dashboard first, and no API route does that. |
| `api.automations.listAutomationMemory`, `getAutomationMemoryFile`, `editAutomationMemory`, `listAutomationSkills`, `getAutomationSkillFile`, `editAutomationSkill` | refused | 404 "Automation not found" for an automation that exists: memory and skills are enabled for selected organizations only. |
| `api.automations.startAutomationEditSession` | not testable | 400 on an automation that runs from its record; 409 "still being set up" on one created with `deferScaffold`, whose setup state stayed `creating` after its setup session. |
| `api.automations.listAutomationSlackDeliveries` | not testable | 404 "Automation has no Slack trigger": it needs a Slack workspace connected to Factory. |
| `api.automations.updateAutomationRunOutcome` | not testable | 404 "Automation run not found": run lists carry no run id, and a session id is refused. |
| `api.serviceAccounts.createServiceAccount` | refused | 402 "Service accounts require an enterprise plan". |
| `api.serviceAccounts.setServiceAccountAccess`, `setServiceAccountOwners`, `setServiceAccountLock` | refused | 409: an agent profile's service account follows its profile. Standalone accounts need Enterprise. |
| `api.serviceAccounts.deleteServiceAccount` | refused | A profile's account goes with its profile (404 on one already deleted); standalone accounts need Enterprise. |
| `api.serviceAccounts.setServiceAccountGitCredential` | not testable | 400: Factory checks the token with GitLab first, and the test holds no real token it may store. |
| `api.serviceAccounts.verifyActAsGrant` | not testable | 403 "requires a service principal"; with one, no API route makes a real `fdg-` grant to check. |
| `api.integrations.recordRemoteDelegationEvent` | not testable | 404 "Delegation not found": delegations come from Slack, Linear, Jira, Teams or Google Chat. |
| `api.readinessReports.getReadinessReport` | not testable | The account has no readiness report (only the `droid` CLI makes them); an unknown id gets 404. |
| `api.automations.openCiWorkflowPullRequest` | not run | Each call leaves a CI job record no API route deletes. The prototype opened one pull request with it, then closed it unmerged. |
| `api.agentProfiles.createAgentProfile`, `duplicateAgentProfile`, `deleteAgentProfile` | not run | Each new profile leaves a service account with status `deleted` that no API route removes. The prototype created and deleted profiles with them. |

Approvals were checked in Executor's call log, where every write has an approval record. The Amp
connection used for the tests approves automatically, so the "Review tool request" page a person
sees in browser approval mode was not checked.

The EU region was not tested: only Enterprise organizations live there. A US key against the EU
host got Factory's 451, as the refusal hint expects.

### Records the tests leave behind

- Revoking a service-account key leaves it listed with `revokedAt`; the test's two revoked keys stay
  on the Org Default profile's account.
- Deleting a session leaves the `execution-*` computer Factory started for it. List them with
  `api.computers.listComputers` and `includeUnlisted: true`, and delete them by id; the tests did.
- Deleting an agent profile leaves its service account with status `deleted`, and opening a CI
  workflow pull request leaves a CI job record. No API route removes either, so these tests didn't
  run those tools.

## Known gaps

- Running Droid on a local checkout (`droid exec`, the SDKs) needs a local `droid` process, which an
  Executor app can't start.
- The `relay.factory.ai` WebSocket is internal to the `droid` program and has no public protocol.
