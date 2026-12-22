# UniFi

Covers every UniFi API one Site Manager API key reaches: Site Manager on `https://api.ui.com` (consoles, sites, devices, ISP metrics, SD-WAN), each console's Network, Protect and InnerSpace applications through Ubiquiti's Cloud Connector (`api.ui.com/v1/connector/consoles/{consoleId}/proxy/<application>/integration`), and UniFi Mobility. Reads and writes are both covered: 184 tools, 81 of them writes.

| Key | API | Spec (vendored) | Tools |
| --- | --- | --- | --- |
| `siteManager` | Site Manager | https://developer.ui.com/site-manager/v1.0.0/openapi.json | 10 |
| `network` | Network application | https://developer.ui.com/network/v11.1.61/openapi.json | 79 (36 writes) |
| `protect` | Protect application | https://developer.ui.com/protect/v7.4.119/openapi.json | 80 (42 writes) |
| `innerspace` | InnerSpace application | https://developer.ui.com/innerspace/v1.3.23/openapi.json | 6 |
| `mobility` | UniFi Mobility | https://developer.ui.com/mobility/v1.0.0/openapi.json | 8 (3 writes) |
| `reveal` | one Network or Protect read in full | hand-written | 1 |

`network`, `protect` and `innerspace` tools take a required `consoleId`: the `id` of a host from `siteManager.hostsSites.listHosts`, whose `reportedState.controllers` lists each application's version and install state. Network site IDs come from `network.sites.getSiteOverviewPage`.

## Auth

API key (`secrets`): create it at https://unifi.ui.com under Settings > API Keys > Create New API Key (steps from https://developer.ui.com/site-manager/v1.0.0/gettingstarted). The key is shown once and is sent as the `X-API-Key` header. Give it the scopes for the APIs you use: Site Manager, and under UniFi Applications, Network, Protect and InnerSpace; Mobility is a separate scope. A call outside the key's scopes answers 403 with UniFi's reason. The Site Manager API has no OAuth. The provider is unchanged from the earlier Site Manager-only package, so connected accounts keep working.

## Hidden credentials and reveal

Reads hide credentials before the agent sees them, at any depth, as `<hidden>`:

| API | Read path | Fields |
| --- | --- | --- |
| network | `/wifi/broadcasts` | `passphrase` |
| network | `/hotspot/guests` | `password` |
| network | `/hotspot/vouchers` | `code` |
| protect | `/cameras/{id}/rtsps-stream` | `high`, `medium`, `low`, `package` |

A write that creates a credential returns it, because the caller asked for it. `reveal.get {consoleId, application, path}` returns one Network or Protect read in full and asks for approval on every call. Its `path` must start with `/v1/` and may not contain `..`, `%2e`, `%5c` or `\` in any case, so it can't climb out of `/integration` to the private Network API.

## Approvals

Every write tool, in every API, asks for approval (`always()`); reads don't. Site Manager's `queryISPMetrics` is sent as POST but only reads, so it is a query. Who answers an approval, and whether Executor asks at all, are Executor settings outside the app.

## Errors

UniFi's own reason reaches the agent for 400, 404, 405, 408, 409, 422 and 429, in Network's, Site Manager's and the connector's error shapes:

- An application that isn't installed or running answers "`<application>` isn't installed or running on this console".
- A 408 says the console didn't answer within the Cloud Connector's 25 seconds.
- A 429 says how long to wait: `Retry-After` in seconds or as a date, else the wait the body states, else about a minute. The Cloud Connector allows 100 requests a minute per console.
- 401, 403 and 5xx keep their status, with UniFi's `code` and `message`.

A write UniFi answers with an empty body, such as Network's deletes, returns `null`.

## Spec corrections

`document.ts` corrects the vendored specs when the package loads, so the files stay byte-identical to Ubiquiti's:

- Component names with spaces become PascalCase, since Executor can't follow a `$ref` that needs encoding. Two Network names that collide get a number (`IPAddressSelector2`).
- Every operation declares a `UniFiError` response for the statuses above.
- Each OpenAPI `discriminator` becomes a `oneOf` of flattened alternatives, so Executor checks a type-dependent body, such as a DNS record or a firewall policy, before sending it and names the missing field.
- Protect's `allOf` bodies closed with `additionalProperties: false` use `unevaluatedProperties: false`, so sensor, siren and chime settings accept their documented fields.

Named corrections in `openapi.ts`, each beside its reason:

| Correction | API | Change |
| --- | --- | --- |
| `connector-path` | Site Manager | removes `/v1/connector/consoles/{id}/*path`: its literal `*path` segment can't forward a path; the application keys cover it |
| `wlan-fast-roaming` | Network | a STANDARD WiFi broadcast with WPA security requires `securityConfiguration.fastRoamingEnabled`, as the console does |
| `named-protocol-case` | Network | firewall named protocols take the uppercase names (`AH`) the console accepts, not the lowercase ones the spec lists |
| `protect-subscriptions` | Protect | removes the three `/v1/subscribe/*` WebSocket paths |
| `liveview-create`, `liveview-update` | Protect | live view writes take `name`, `isGlobal`, `layout` and `slots` (required on create, plus optional `isDefault`), not the read-only `id`, `modelKey` and `owner` |

## Updating a spec

1. Change the version in `scripts/vendor-openapi.ts`'s `unifi` target.
2. `node scripts/vendor-openapi.ts unifi` rewrites `packages/unifi/<api>.json`.
3. `node --test packages/unifi/*.test.ts`, then `scripts/check.sh unifi`.

A named correction whose target is gone throws, naming itself and the spec, for example `UniFi correction "wlan-fast-roaming" no longer fits UniFi Network API 9.1.120: … is missing`. Fix or drop that correction before deploying. The generic transforms read the spec they change, so they need no update. A console on an older Network release gets the pinned tools; an operation its release lacks answers UniFi's 404.

## Gaps

- Not tested against a live console: Protect and InnerSpace (not installed on the test console, which answers the not-installed error), Mobility (the test key lacks its scope, which answers 403), and the Protect body corrections (checked offline). Nine Network writes act only on existing clients, devices or guests and were not run: client actions, device adopt, remove and actions, port actions, guest unauthorize, and guest WiFi password issue and revoke. The rate-limit and timeout messages are tested against the documented 429 and 408, not by loading a console.
- Executor's tool signatures stop at eight levels of nesting, so fields nine levels deep show as `unknown` there: firewall policy traffic and protocol filters, network DHCP and IPv6 settings, traffic matching list items, WiFi broadcast RADIUS and MAC authentication settings, the device tag filter, and Protect external arm profile schedules. Executor still checks them against the spec before sending. Protect's closed settings objects show `[key: string]: unknown` although unknown keys are rejected.
- Known spec gap: a WiFi broadcast needs `network` when it uses OPEN security, or WPA2 with a `passphrase` rather than preshared keys, though Network 11.1.61's spec marks it optional. No correction checks it; the console's 400 names the fix ("open security requires network setting", "WPA2 personal security requires exactly one of [preshared keys setting, all of [network setting, passphrase setting]]"), and the tool error passes that on. `network: { type: "NATIVE" }` uses the native network.
- Consoles are reached only through the Cloud Connector, not on their local address, and only the documented `/v1/` routes are tools.
- The icon is a community redraw of the UniFi mark (https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main/svg/unifi.svg), not a vendor file. Ubiquiti publishes no UniFi SVG, and its only reachable official asset (www.ui.com apple-touch-icon) is the parent company's mark; unifi.ui.com's own icon returned 403.
