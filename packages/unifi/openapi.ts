import type { OpenapiToolNamesOptions } from "apps/openapi";
import { correct, type Correction, type Json } from "./document.ts";
import network from "./network.json" with { type: "json" };
import siteManager from "./site-manager.json" with { type: "json" };

// One API key reaches Site Manager on api.ui.com and, through Ubiquiti's Cloud Connector, each
// console's applications at /v1/connector/consoles/{consoleId}/proxy/<application>/integration.
// The documents are Ubiquiti's own, committed by scripts/vendor-openapi.ts and corrected on load.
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
  edit: () => undefined,
};

export const siteManagerOptions = {
  source: { document: correct(siteManager, [connectorPath]) },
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
    source: { document: correct(document, corrections) },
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
  edit: (allOf) => [
    ...(allOf as Json[]),
    {
      type: "object",
      properties: {
        securityConfiguration: {
          if: { properties: { type: { not: { const: "OPEN" } } }, required: ["type"] },
          then: { required: ["fastRoamingEnabled"] },
        },
      },
    },
  ],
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
    const { discriminator, properties } = base as { discriminator: { mapping: Record<string, string> }; properties: Record<string, object> };
    return { ...(base as object), properties: { ...properties, name: { ...properties.name, enum: Object.keys(discriminator.mapping) } } } as unknown as Json;
  },
});

export const networkOptions = connector("network", network, [
  wlanFastRoaming,
  ...["FirewallPolicyIPv4NamedProtocol", "FirewallPolicyIPv6NamedProtocol", "FirewallPolicyIPv4AndIPv6NamedProtocol"].map(namedProtocolCase),
]);

/** scripts/tools.ts lists the tools of `options`. */
export const options = networkOptions;
