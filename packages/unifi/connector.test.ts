import assert from "node:assert/strict";
import { test } from "node:test";
import { revealRouter, uniFiFetch, type Api } from "./connector.ts";
import { networkOptions } from "./openapi.ts";
import { routerTool, tool } from "./testing.ts";

const C = "https://api.ui.com/v1/connector/consoles/ABC%3A1/proxy";
const site = "/integration/v1/sites/88f7af54-98f8-306a-a1c7-c9349722b1f6";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "content-length": "1" } });
const call = async (api: Api, response: Response, path: string, method = "GET") =>
  uniFiFetch(async () => response, api)(api === "network" || api === "protect" ? `${C}/${api}${path}` : `https://api.ui.com${path}`, { method });

test("a WiFi broadcast read hides the passphrase at any depth and keeps other fields", async () => {
  const response = await call(
    "network",
    json({ id: "w1", name: "NFO", securityConfiguration: { type: "WPA2_PERSONAL", passphrase: "s3cret-pass" } }),
    `${site}/wifi/broadcasts/w1`,
  );
  assert.deepEqual(await response.json(), { id: "w1", name: "NFO", securityConfiguration: { type: "WPA2_PERSONAL", passphrase: "<hidden>" } });
  assert.equal(response.headers.get("content-length"), null);
});

test("voucher lists hide codes, guest lists hide personal WiFi passwords, camera streams hide URLs", async () => {
  const vouchers = await call("network", json({ data: [{ id: "v1", code: "4861409510", name: "lobby" }] }), `${site}/hotspot/vouchers`);
  assert.deepEqual(await vouchers.json(), { data: [{ id: "v1", code: "<hidden>", name: "lobby" }] });
  const guests = await call("network", json({ data: [{ id: "g1", personalWifiPassword: { password: "pw" } }] }), `${site}/hotspot/guests`);
  assert.deepEqual(await guests.json(), { data: [{ id: "g1", personalWifiPassword: { password: "<hidden>" } }] });
  const streams = await call("protect", json({ high: "rtsps://h", low: null }), "/integration/v1/cameras/c1/rtsps-stream");
  assert.deepEqual(await streams.json(), { high: "<hidden>", low: null });
});

test("a write keeps the credential it returns", async () => {
  const response = await call("network", json({ securityConfiguration: { passphrase: "new-pass" } }), `${site}/wifi/broadcasts/w1`, "PUT");
  assert.deepEqual(await response.json(), { securityConfiguration: { passphrase: "new-pass" } });
});

test("other paths and other APIs pass through untouched", async () => {
  const devices = await call("network", json({ data: [{ code: "keep", password: "keep" }] }), `${site}/devices`);
  assert.deepEqual(await devices.json(), { data: [{ code: "keep", password: "keep" }] });
  const hosts = await call("siteManager", json({ data: [{ passphrase: "keep" }] }), "/v1/wifi/broadcasts");
  assert.deepEqual(await hosts.json(), { data: [{ passphrase: "keep" }] });
});

test("401, 403 and 5xx keep their status, with UniFi's { code, message } as { error: { code, message } }", async () => {
  const forbidden = await call("network", json({ code: "forbidden", message: "forbidden: host not found", httpStatusCode: 403 }, 403), `${site}/devices`);
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: { code: "forbidden", message: "forbidden: host not found" } });
  const codeless = await call("siteManager", json({ message: "x" }, 500), "/v1/hosts");
  assert.deepEqual(await codeless.json(), { message: "x" });
});

const tagged = async (response: Response) => {
  const body = await response.json();
  assert.equal(body._tag, "UniFiError");
  return body.message as string;
};

test("declared statuses carry UniFi's own message: Network and api.ui.com error shapes, and the connector's bare 404", async () => {
  const missing = { statusCode: 404, statusName: "NOT_FOUND", code: "api.resource-not-found", message: "Requested resource does not exist" };
  assert.equal(await tagged(await call("network", json(missing, 404), `${site}/devices/x`)), "Requested resource does not exist (NOT_FOUND, api.resource-not-found)");
  assert.equal(await tagged(await call("siteManager", json({ code: "bad_request", message: "bad host id", httpStatusCode: 400 }, 400), "/v1/hosts/x")), "bad host id (bad_request)");
  const plain = await call("protect", new Response("OK", { status: 404, headers: { "content-type": "text/plain" } }), "/integration/v1/meta/info");
  assert.equal(plain.status, 404);
  assert.match(await tagged(plain), /^protect isn't installed or running on this console/);
  const odd = await call("siteManager", new Response("<html>", { status: 400, headers: { "content-type": "text/html" } }), "/v1/hosts");
  assert.equal(await tagged(odd), "UniFi answered HTTP 400 without a readable error message.");
});

test("a 408 says the console timed out, not that UniFi rejected the call", async () => {
  const message = await tagged(await call("network", json({ code: "DeviceTimeout", message: "Device connection timeout" }, 408), `${site}/devices`));
  assert.match(message, /^Device connection timeout \(DeviceTimeout\)\. The console didn't answer within the Cloud Connector's 25 seconds/);
});

test("a 429 says how long to wait: Retry-After in seconds or as a date, else the body's wait, else about a minute", async () => {
  const limited = (headers: Record<string, string>, body: unknown) =>
    new Response(JSON.stringify(body), { status: 429, headers: { "content-type": "application/json", ...headers } });
  const documented = { code: "rate_limit", httpStatusCode: 429, message: "rate limit exceeded, retry after 5.372786998s" };
  const seconds = await tagged(await call("network", limited({ "retry-after": "7" }, documented), `${site}/devices`));
  assert.equal(seconds, "rate limit exceeded, retry after 5.372786998s (rate_limit). The Cloud Connector allows 100 requests a minute per console; retry after 7 seconds.");
  const date = new Date(Date.now() + 30_500).toUTCString();
  assert.match(await tagged(await call("network", limited({ "retry-after": date }, documented), `${site}/devices`)), /retry after (30|31) seconds\.$/);
  assert.match(await tagged(await call("network", limited({}, documented), `${site}/devices`)), /retry after 6 seconds\.$/);
  const bare = await tagged(await call("mobility", limited({}, { code: "rate_limit", message: "rate limit exceeded" }), "/v1/mobility/workspaces"));
  assert.equal(bare, "rate limit exceeded (rate_limit). UniFi's Site Manager API limits requests per minute; retry after about a minute.");
});

test("an empty success body on a write becomes 204, and a write with a body or a read is left alone", async () => {
  const empty = await call("network", new Response("", { status: 200, headers: { "content-type": "application/json" } }), `${site}/firewall/zones/z1`, "DELETE");
  assert.equal(empty.status, 204);
  const created = await call("network", json({ id: "z1" }, 201), `${site}/firewall/zones`, "POST");
  assert.deepEqual(await created.json(), { id: "z1" });
  const read = await call("network", new Response("", { status: 200, headers: { "content-type": "application/json" } }), `${site}/devices`);
  assert.equal(read.status, 200);
});

const routerToolFor = async (name: string, respond: () => Response) =>
  (await routerTool(networkOptions, name, uniFiFetch(async () => respond(), "network"))).run;
const zone = { path: { consoleId: "C:1", siteId: "88f7af54-98f8-306a-a1c7-c9349722b1f6", firewallZoneId: "0266d17d-bffc-43a0-909e-4fa0f3556c47" } };

test("through the router: an empty 200 delete returns null, and UniFi's 404 reason reaches the error", async () => {
  const deleted = await routerToolFor("firewall.deleteFirewallZone", () => new Response("", { status: 200, headers: { "content-type": "application/json" } }));
  assert.deepEqual(await deleted(zone), { value: null });
  const missing = await routerToolFor("firewall.deleteFirewallZone", () =>
    Response.json({ statusCode: 404, statusName: "NOT_FOUND", code: "api.resource-not-found", message: "Requested resource does not exist" }, { status: 404 }),
  );
  assert.deepEqual(await missing(zone), {
    error: { _tag: "OpenapiResponseError", code: "UniFiError", status: 404, message: "Requested resource does not exist (NOT_FOUND, api.resource-not-found)" },
  });
});

test("through the router: a 429 is rate_limited, with the wait time in its upstream message", async () => {
  const limited = await routerToolFor("firewall.deleteFirewallZone", () =>
    new Response(JSON.stringify({ code: "rate_limit", message: "rate limit exceeded, retry after 5.37s" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "6" },
    }),
  );
  const { error } = (await limited(zone)) as { error: { _tag: string; reason: string; upstream: { message: string } } };
  assert.equal(error._tag, "ProviderError");
  assert.equal(error.reason, "rate_limited");
  assert.match(error.upstream.message, /retry after 6 seconds\.$/);
});

test("reveal.get takes paths under /v1/ and rejects every dot-segment or backslash spelling before sending", async () => {
  const { check } = await tool(revealRouter("t"), "get", async () => assert.fail("nothing is sent"));
  const input = (path: string) => ({ consoleId: "ABC:1", application: "network", path });
  assert.equal(check(input("/v1/sites/s1/wifi/broadcasts/w1")), "ok");
  assert.equal(check(input("/v1/sites?limit=1")), "ok");
  for (const path of ["/v1/../x", "/v1/%2e%2e/x", "/v1/.%2E/x", "/v1/a\\b", "/v1/%5Cx", "/v2/x", "/proxy/network/api/self"])
    assert.match(check(input(path)), /path/, path);
  assert.match(check({ ...input("/v1/x"), application: "innerspace" }), /application/);
});

test("reveal.get returns the passphrase reads hide, and an error carries UniFi's reason", async () => {
  const seen: string[] = [];
  const answer = (response: Response) => async (url: string | URL | Request, init?: RequestInit) => {
    seen.push(`${String(url)} ${new Headers(init?.headers).get("x-api-key")}`);
    return response;
  };
  const wlan = { id: "w1", securityConfiguration: { type: "WPA2_PERSONAL", passphrase: "s3cret-pass" } };
  const found = await tool(revealRouter("k"), "get", answer(json(wlan)));
  assert.deepEqual(await found.run({ consoleId: "ABC:1", application: "network", path: "/v1/sites/s1/wifi/broadcasts/w1" }), { value: wlan });
  assert.deepEqual(seen, [`${C}/network${site.replace("88f7af54-98f8-306a-a1c7-c9349722b1f6", "s1")}/wifi/broadcasts/w1 k`]);
  const missing = await tool(revealRouter("k"), "get", answer(new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } })));
  const { error } = (await missing.run({ consoleId: "ABC:1", application: "protect", path: "/v1/cameras" })) as { error: { _tag: string; reason: string; upstream: { message: string } } };
  assert.equal(error._tag, "ProviderError");
  assert.equal(error.reason, "rejected");
  assert.match(error.upstream.message, /^protect isn't installed or running on this console/);
});
