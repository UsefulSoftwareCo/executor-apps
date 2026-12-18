import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Option } from "effect";
import { correct, declaredErrorStatuses, refSafeNames, typedVariants } from "./document.ts";
import { innerspaceOptions, mobilityOptions, networkOptions, protectOptions, siteManagerOptions } from "./openapi.ts";
import { openapiToolNames } from "apps/openapi";
import { routerTool } from "./testing.ts";
import network from "./network.json" with { type: "json" };

const corrected = {
  siteManager: siteManagerOptions.source.document,
  network: networkOptions.source.document,
  protect: protectOptions.source.document,
  innerspace: innerspaceOptions.source.document,
  mobility: mobilityOptions.source.document,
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
  assert.deepEqual(after.filter((name) => name !== "UniFiError" && !name.endsWith("Variants")).length, before.length);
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

test("a correction whose target is missing, or no longer has its shape, fails naming itself and the spec", () => {
  const document = { info: { title: "UniFi Network API", version: "10.1.84" }, paths: { "/v1/y": { get: {} } } };
  const run = (pointer: string, edit: () => Option.Option<undefined>) => () => Effect.runSync(correct(document, [{ name: "connector-path", pointer, edit }]));
  assert.throws(run("/paths/~1v1~1x", () => Option.some(undefined)), /UniFi correction "connector-path" no longer fits UniFi Network API 10\.1\.84: \/paths\/~1v1~1x is missing/);
  assert.throws(run("/paths/~1v1~1y", () => Option.none()), /UniFi correction "connector-path" no longer fits UniFi Network API 10\.1\.84: \/paths\/~1v1~1y/);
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

// Bodies Executor checks before a call. Each rejection must name the field UniFi would reject.
const path = { consoleId: "C:1", siteId: "88f7af54-98f8-306a-a1c7-c9349722b1f6" };
const checker = async (name: string) => (await routerTool(networkOptions, name, async () => new Response(null, { status: 204 }))).check;

test("a DNS policy is checked against its type: an A record needs ipv4Address, a CNAME needs targetDomain", async () => {
  const check = await checker("dnsPolicies.createDnsPolicy");
  const a = { type: "A_RECORD", domain: "amp-test.example", enabled: false, ttlSeconds: 60 };
  assert.match(check({ path, body: a }), /at \["body"\]\["ipv4Address"\]/);
  assert.equal(check({ path, body: { ...a, ipv4Address: "192.0.2.1" } }), "ok");
  assert.match(check({ path, body: { ...a, type: "CNAME_RECORD", ipv4Address: "192.0.2.1" } }), /at \["body"\]\["targetDomain"\]/);
});

test("a STANDARD WPA2 WLAN needs securityConfiguration.fastRoamingEnabled; an OPEN one doesn't", async () => {
  const check = await checker("wiFiBroadcasts.createWifiBroadcast");
  const flags = ["hideName", "clientIsolationEnabled", "multicastToUnicastConversionEnabled", "uapsdEnabled", "channel2gLockedTo6", "dtimPeriod2gLockedTo3", "advertiseDeviceName", "arpProxyEnabled", "bssTransitionEnabled"];
  const body: Record<string, unknown> & { securityConfiguration: object } = { type: "STANDARD", name: "AMP-TEST", enabled: false, broadcastingFrequenciesGHz: [2.4], ...Object.fromEntries(flags.map((f) => [f, false])), securityConfiguration: { type: "WPA2_PERSONAL", passphrase: "x".repeat(12) } };
  assert.match(check({ path, body }), /at \["body"\]\["securityConfiguration"\]\["fastRoamingEnabled"\]/);
  assert.equal(check({ path, body: { ...body, securityConfiguration: { ...body.securityConfiguration, fastRoamingEnabled: false } } }), "ok");
  assert.equal(check({ path, body: { ...body, securityConfiguration: { type: "OPEN" } } }), "ok");
  const { bssTransitionEnabled: _, ...withoutStandardField } = body;
  assert.match(check({ path, body: { ...withoutStandardField, securityConfiguration: { type: "OPEN" } } }), /at \["body"\]\["bssTransitionEnabled"\]/);
});

test("a firewall policy's nested unions are checked: action type, and named protocols in the console's uppercase form", async () => {
  const check = await checker("firewall.createFirewallPolicy");
  const zone = { zoneId: "88f7af54-98f8-306a-a1c7-c9349722b1f6" };
  const policy = (action: object, protocol: string) => ({
    name: "AMP-TEST", enabled: false, loggingEnabled: false, action, source: zone, destination: zone,
    ipProtocolScope: { ipVersion: "IPV4", protocolFilter: { type: "NAMED_PROTOCOL", matchOpposite: false, protocol: { name: protocol } } },
  });
  assert.equal(check({ path, body: policy({ type: "ALLOW", allowReturnTraffic: false }, "AH") }), "ok");
  assert.match(check({ path, body: policy({ type: "ALLOW" }, "AH") }), /at \["body"\]\["action"\]\["allowReturnTraffic"\]/);
  assert.match(check({ path, body: policy({ type: "DROP" }, "AH") }), /at \["body"\]\["action"\]\["type"\]/);
  assert.match(check({ path, body: policy({ type: "BLOCK" }, "ah") }), /at \["body"\]\["ipProtocolScope"\]\["protocolFilter"\]\["protocol"\]\["name"\]/);
});

test("a variant keeps extending its base, while other references select among the variants", () => {
  const schemas = (corrected.network.components as any).schemas as Record<string, any>;
  assert.deepEqual(schemas.IntegrationDnsARecordCreateUpdateDto.allOf[0], { $ref: "#/components/schemas/CreateOrUpdateDNSPolicy" });
  const body = (corrected.network.paths as any)["/v1/sites/{siteId}/dns/policies"].post.requestBody.content["application/json"].schema;
  assert.deepEqual(body, { $ref: "#/components/schemas/CreateOrUpdateDNSPolicyVariants" });
  // Alternatives are flattened objects, since each allOf hop costs Executor's signatures a nesting level.
  const alternatives = schemas.CreateOrUpdateDNSPolicyVariants.oneOf;
  assert.ok(alternatives.every((a: any) => a.type === "object" && a.allOf === undefined));
  assert.deepEqual(alternatives.map((a: any) => a.properties.type.const).sort(), ["AAAA_RECORD", "A_RECORD", "CNAME_RECORD", "FORWARD_DOMAIN", "MX_RECORD", "SRV_RECORD", "TXT_RECORD"]);
  assert.ok(alternatives.find((a: any) => a.properties.type.const === "A_RECORD").required.includes("ipv4Address"));
  // Values that share a variant share an alternative: 48 IPv4 named protocols, two variants.
  const named = schemas.FirewallPolicyIPv4NamedProtocolVariants.oneOf;
  assert.equal(named.length, 2);
  assert.ok(named.some((a: any) => a.properties.name.enum?.includes("AH")));
});

test("each API lists its tools: Protect without its WebSocket subscriptions", async () => {
  const counts = async (options: Parameters<typeof openapiToolNames>[0]) => (await openapiToolNames(options)).tools.length;
  assert.deepEqual(
    { protect: await counts(protectOptions), innerspace: await counts(innerspaceOptions), mobility: await counts(mobilityOptions) },
    { protect: 80, innerspace: 6, mobility: 8 },
  );
});

const protectChecker = async (name: string) => (await routerTool(protectOptions, name, async () => new Response(null, { status: 204 }))).check;
const camera = { path: { consoleId: "C:1", id: "66d025b301ebc903e80003ea" } };

test("a Protect live view is created with its slots and updated without isDefault or owner", async () => {
  const create = await protectChecker("liveViewManagement.postLiveviews");
  const view = { name: "AMP-TEST", isGlobal: false, layout: 1, slots: [{ cameras: [], cycleMode: "time", cycleInterval: 10 }] };
  assert.equal(create({ path: { consoleId: "C:1" }, body: view }), "ok");
  assert.equal(create({ path: { consoleId: "C:1" }, body: { ...view, isDefault: false } }), "ok");
  const { slots: _, ...withoutSlots } = view;
  assert.match(create({ path: { consoleId: "C:1" }, body: withoutSlots }), /at \["body"\]\["slots"\]/);
  const update = await protectChecker("liveViewManagement.patchLiveviews");
  assert.equal(update({ ...camera, body: { name: "AMP-TEST-2" } }), "ok");
  assert.match(update({ ...camera, body: { name: "AMP-TEST-2", isDefault: true } }), /isDefault/);
  assert.match(update({ ...camera, body: { owner: "66d025b301ebc903e80003eb" } }), /owner/);
});

test("Protect's closed allOf bodies accept their documented fields and still reject unknown ones", async () => {
  const sensor = await protectChecker("sensorInformationManagement.patchSensors");
  assert.equal(sensor({ ...camera, body: { lightSettings: { isEnabled: true, lowThreshold: 20 } } }), "ok");
  assert.match(sensor({ ...camera, body: { lightSettings: { isEnabled: true, brightness: 3 } } }), /brightness/);
  const siren = await protectChecker("sirenInformationManagement.patchSirens");
  assert.equal(siren({ ...camera, body: { ledSettings: { isEnabled: false } } }), "ok");
  assert.match(siren({ ...camera, body: { ledSettings: { isEnabled: false, colour: "red" } } }), /colour/);
});

test("a discriminator value its own property doesn't allow throws, naming the schema", () => {
  const document = { info: { title: "T", version: "1" }, components: { schemas: {
    Base: { type: "object", properties: { kind: { enum: ["a"] } }, discriminator: { propertyName: "kind", mapping: { A: "#/components/schemas/V" } } },
    V: { allOf: [{ $ref: "#/components/schemas/Base" }] },
  } } };
  assert.throws(() => Effect.runSync(typedVariants(structuredClone(document))), /T 1: Base's discriminator value A isn't allowed by its kind property/);
});
