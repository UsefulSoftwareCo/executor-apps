import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

export const options = {
  source: { url: "https://api.swarmsync.ai/openapi.json" },
  baseUrl: "https://api.swarmsync.ai",
  allowedOrigin: "https://api.swarmsync.ai",
  securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
  // The document declares no security; send the account's credential on every operation but the public ones in document.ts.
  fallbackSecurity: [{ bearer: [] }],
  methods: { apiKey: [{ scheme: "bearer", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
