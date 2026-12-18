import type { OpenapiToolNamesOptions } from "apps/openapi";
import { Effect, Option } from "effect";
import { correct, isJsonObject, type Correction } from "./document.ts";
import innerspace from "./innerspace.json" with { type: "json" };
import mobility from "./mobility.json" with { type: "json" };
import network from "./network.json" with { type: "json" };
import protect from "./protect.json" with { type: "json" };
import siteManager from "./site-manager.json" with { type: "json" };

// One API key reaches Site Manager on api.ui.com and, through Ubiquiti's Cloud Connector, each
// console's applications at /v1/connector/consoles/{consoleId}/proxy/<application>/integration.
// The documents are Ubiquiti's own, committed by scripts/vendor-openapi.ts and corrected on load:
// a correction that no longer fits throws, naming itself.
const corrected = (document: object, corrections: readonly Correction[] = []) => Effect.runSync(correct(document, corrections));

const key = {
  securitySchemes: { "site-manager-api-key": { type: "apiKey", in: "header", name: "X-API-Key" } },
  methods: { apiKey: [{ scheme: "site-manager-api-key", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} as const;

/** The connector paths end in a literal "*path" segment, not a "{path}" template, so the framework
 * would send the literal text and never forward the caller's path. The application routers cover them. */
const connectorPath: Correction = {
  name: "connector-path",
  pointer: "/paths/~1v1~1connector~1consoles~1{id}~1*path",
  edit: () => Option.some(undefined),
};

export const siteManagerOptions = {
  source: { document: corrected(siteManager, [connectorPath]) },
  allowedOrigin: "https://api.ui.com",
  ...key,
  // Querying ISP metrics only reads, though it is sent as POST.
  kinds: { queryISPMetrics: "query" },
} satisfies OpenapiToolNamesOptions;

export type Application = "network" | "protect" | "innerspace";

// The framework fixes one base URL per operation, so the console goes in a path prefix: each tool
// takes a required consoleId, the `id` of a host from siteManager.hostsSites.listHosts. The
// application documents declare no security, so the key is sent as a fallback.
const connector = (application: Application, document: object, corrections: readonly Correction[] = []) =>
  ({
    source: { document: corrected(document, corrections) },
    allowedOrigin: "https://api.ui.com",
    baseUrl: "https://api.ui.com",
    pathPrefix: `/v1/connector/consoles/{consoleId}/proxy/${application}/integration`,
    ...key,
    fallbackSecurity: [{ "site-manager-api-key": [] }],
  }) satisfies OpenapiToolNamesOptions;

/**
 * A STANDARD WiFi broadcast with WPA security needs securityConfiguration.fastRoamingEnabled, though
 * the spec marks it optional: the console answers "WPA security combined with standard WiFi requires
 * fast roaming setting".
 */
const wlanFastRoaming: Correction = {
  name: "wlan-fast-roaming",
  pointer: "/components/schemas/IntegrationStandardWifiBroadcastCreateUpdateDto/allOf",
  edit: (allOf) =>
    Array.isArray(allOf)
      ? Option.some([
          ...allOf,
          {
            type: "object",
            properties: {
              securityConfiguration: {
                if: { properties: { type: { not: { const: "OPEN" } } }, required: ["type"] },
                then: { required: ["fastRoamingEnabled"] },
              },
            },
          },
        ])
      : Option.none(),
};

/**
 * The named-protocol filters list lowercase protocol names ("ah", "ax.25") but discriminate on the
 * uppercase forms ("AH", "AX_25"). The console accepts only the uppercase form: "ah" is answered with
 * "Invalid $.ipProtocolScope.protocolFilter.protocol.name value 'ah'". Allow the uppercase forms.
 */
const namedProtocolCase = (schema: string): Correction => ({
  name: "named-protocol-case",
  pointer: `/components/schemas/${schema}`,
  edit: (base) => {
    if (!isJsonObject(base) || !isJsonObject(base.discriminator) || !isJsonObject(base.discriminator.mapping)) return Option.none();
    if (!isJsonObject(base.properties) || !isJsonObject(base.properties.name)) return Option.none();
    const name = { ...base.properties.name, enum: Object.keys(base.discriminator.mapping) };
    return Option.some({ ...base, properties: { ...base.properties, name } });
  },
});

export const networkOptions = connector("network", network, [
  wlanFastRoaming,
  ...["FirewallPolicyIPv4NamedProtocol", "FirewallPolicyIPv6NamedProtocol", "FirewallPolicyIPv4AndIPv6NamedProtocol"].map(namedProtocolCase),
]);

/** Protect's WebSocket subscriptions aren't request and response calls, so they can't be tools. */
const protectSubscriptions: Correction[] = ["devices", "events", "updates"].map((topic) => ({
  name: "protect-subscriptions",
  pointer: `/paths/~1v1~1subscribe~1${topic}`,
  edit: () => Option.some(undefined),
}));

/**
 * The live view writes take the whole live view schema, which requires the read-only id, modelKey and
 * owner. The console takes name, isGlobal, layout and slots on create, with isDefault optional, and
 * the same fields on update, each optional and without isDefault (as uiprotect sends them).
 */
const liveview = protect.components.schemas.liveview.properties;
const liveviewBody = (name: string, method: "post" | "patch", path: string, required: readonly string[]): Correction => ({
  name,
  pointer: `/paths/${path.replaceAll("/", "~1")}/${method}/requestBody/content/application~1json/schema`,
  edit: () =>
    Option.some({
      type: "object",
      properties: {
        name: liveview.name,
        isGlobal: liveview.isGlobal,
        layout: liveview.layout,
        slots: liveview.slots,
        ...(method === "post" ? { isDefault: liveview.isDefault } : {}),
      },
      ...(required.length > 0 ? { required: [...required] } : {}),
      additionalProperties: false,
    }),
});

export const protectOptions = connector("protect", protect, [
  ...protectSubscriptions,
  liveviewBody("liveview-create", "post", "/v1/liveviews", ["name", "isGlobal", "layout", "slots"]),
  liveviewBody("liveview-update", "patch", "/v1/liveviews/{id}", []),
]);

export const innerspaceOptions = connector("innerspace", innerspace);

// Mobility is on api.ui.com itself and declares the key as its own ApiKey scheme.
export const mobilityOptions = {
  source: { document: corrected(mobility) },
  allowedOrigin: "https://api.ui.com",
  baseUrl: "https://api.ui.com",
  securitySchemes: { ApiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
  methods: { apiKey: [{ scheme: "ApiKey", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;

/** scripts/tools.ts lists the tools of `options`. */
export const options = networkOptions;
