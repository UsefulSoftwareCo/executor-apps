import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

export const options = {
  source: { url: "https://api.getredo.com/v2.2/openapi.json" },
  allowedOrigin: "https://api.getredo.com",
  securitySchemes: { Bearer: { type: "http", scheme: "bearer" } },
  // The document declares no security; send the account's credential on every operation but the public ones in document.ts.
  fallbackSecurity: [{ Bearer: [] }],
  methods: { apiKey: [{ scheme: "Bearer", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
