import type { OpenapiToolNamesOptions } from "apps/openapi";
import { correct, type Correction } from "./document.ts";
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

export const networkOptions = connector("network", network);

/** scripts/tools.ts lists the tools of `options`. */
export const options = networkOptions;
