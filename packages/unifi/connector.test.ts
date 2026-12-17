import assert from "node:assert/strict";
import { test } from "node:test";
import { uniFiFetch, type Api } from "./connector.ts";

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

test("UniFi's { code, message } error becomes { error: { code, message } }, and other errors pass through", async () => {
  const forbidden = await call("network", json({ code: "forbidden", message: "forbidden: host not found", httpStatusCode: 403 }, 403), `${site}/devices`);
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: { code: "forbidden", message: "forbidden: host not found" } });
  const plain = await call("protect", new Response("OK", { status: 404, headers: { "content-type": "text/plain" } }), "/integration/v1/meta/info");
  assert.equal(plain.status, 404);
  assert.equal(await plain.text(), "OK");
  const codeless = await call("siteManager", json({ message: "x" }, 500), "/v1/hosts");
  assert.deepEqual(await codeless.json(), { message: "x" });
});
