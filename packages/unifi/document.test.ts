import assert from "node:assert/strict";
import { test } from "node:test";
import { correct, declaredErrorStatuses, refSafeNames } from "./document.ts";
import { networkOptions, siteManagerOptions } from "./openapi.ts";
import innerspace from "./innerspace.json" with { type: "json" };
import mobility from "./mobility.json" with { type: "json" };
import network from "./network.json" with { type: "json" };
import protect from "./protect.json" with { type: "json" };

const corrected = {
  siteManager: siteManagerOptions.source.document,
  network: networkOptions.source.document,
  protect: correct(protect),
  innerspace: correct(innerspace),
  mobility: correct(mobility),
};

const refs = (value: unknown, out: string[] = []): string[] => {
  if (Array.isArray(value)) for (const item of value) refs(item, out);
  else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string") out.push(item);
      else if (key === "mapping" && item !== null && typeof item === "object") out.push(...Object.values(item).filter((v) => typeof v === "string"));
      else refs(item, out);
    }
  return out;
};
const resolve = (document: object, ref: string) =>
  ref
    .slice(2)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce<unknown>((node, token) => (node !== null && typeof node === "object" ? (node as Record<string, unknown>)[token] : undefined), document);

test("every component name and reference in every corrected spec needs no URI encoding", () => {
  for (const [api, document] of Object.entries(corrected)) {
    const components = (document.components ?? {}) as Record<string, Record<string, unknown>>;
    for (const [section, entries] of Object.entries(components))
      for (const name of Object.keys(entries)) assert.match(name, /^[A-Za-z0-9_.-]+$/, `${api}: components/${section}/${name}`);
    for (const ref of refs(document)) {
      assert.equal(encodeURI(ref), ref, `${api}: ${ref}`);
      assert.notEqual(resolve(document, ref), undefined, `${api}: ${ref} doesn't resolve`);
    }
  }
});

test("renaming keeps every schema: Network's spaced names become PascalCase", () => {
  const before = Object.keys((network as { components: { schemas: object } }).components.schemas);
  const after = Object.keys((corrected.network.components as { schemas: object }).schemas);
  assert.deepEqual(after.filter((name) => name !== "UniFiError").length, before.length);
  assert.ok(before.includes("Create or update firewall zone"));
  assert.ok(after.includes("CreateOrUpdateFirewallZone"));
});

test("names that would rename to the same component get a number, and references follow each one", () => {
  const document = {
    components: { schemas: { "IP Address selector": { title: "a" }, FirewallZone: { title: "b" }, "IP address selector": { title: "c" }, "Firewall zone": { title: "d" } } },
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { oneOf: [
      { $ref: "#/components/schemas/IP address selector" }, { $ref: "#/components/schemas/Firewall zone" }, { $ref: "#/components/schemas/FirewallZone" } ] } } } } } } } },
  };
  const result = refSafeNames(structuredClone(document) as never) as unknown as typeof document & { components: { schemas: Record<string, { title: string }> } };
  const titles = Object.fromEntries(Object.entries(result.components.schemas).map(([name, schema]) => [name, schema.title]));
  assert.deepEqual(titles, { IPAddressSelector: "a", FirewallZone: "b", IPAddressSelector2: "c", FirewallZone2: "d" });
  const oneOf = result.paths["/x"].get.responses[200].content["application/json"].schema.oneOf.map((s) => s.$ref);
  assert.deepEqual(oneOf, ["#/components/schemas/IPAddressSelector2", "#/components/schemas/FirewallZone2", "#/components/schemas/FirewallZone"]);
});

test("a correction whose target is missing throws, naming itself and the spec", () => {
  const document = { info: { title: "UniFi Network API", version: "10.1.84" }, paths: {} };
  assert.throws(
    () => correct(document, [{ name: "connector-path", pointer: "/paths/~1v1~1x", edit: () => undefined }]),
    /UniFi correction "connector-path" no longer fits UniFi Network API 10\.1\.84: \/paths\/~1v1~1x is missing/,
  );
});

test("correcting leaves the vendored document unchanged", () => {
  assert.ok("Create or update firewall zone" in (network as { components: { schemas: object } }).components.schemas);
  assert.equal(Object.keys(corrected.siteManager.paths as object).some((path) => path.includes("*path")), false);
});

test("every operation in every spec declares UniFiError for each status UniFi explains", () => {
  assert.deepEqual(declaredErrorStatuses, [400, 404, 405, 408, 409, 422, 429]);
  for (const [api, document] of Object.entries(corrected)) {
    const responses = (document.components as { responses: Record<string, unknown> }).responses;
    assert.ok(responses.UniFiError, api);
    let operations = 0;
    for (const [path, item] of Object.entries(document.paths as Record<string, Record<string, { responses: Record<string, unknown> }>>))
      for (const [method, operation] of Object.entries(item)) {
        if (!["get", "put", "post", "delete", "patch"].includes(method)) continue;
        operations++;
        for (const status of declaredErrorStatuses)
          assert.deepEqual(operation.responses[String(status)], { $ref: "#/components/responses/UniFiError" }, `${api} ${method} ${path} ${status}`);
      }
    assert.ok(operations > 0, api);
  }
});
