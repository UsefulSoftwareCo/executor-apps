import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// Fiber AI's document declares no security scheme: it asks for `apiKey` as a required query parameter on
// GET/DELETE calls and as a required body property on POST/PUT/PATCH calls, although the server also accepts the
// key in an `x-api-key` header. document.ts binds every operation to the header scheme and drops `apiKey`, so the
// account credential is injected at call time and never enters a tool's input schema.
export const options = {
  source: { url: "https://api.fiber.ai/openapi.json" },
  allowedOrigin: "https://api.fiber.ai",
  securitySchemes: { apiKeyAuth: { type: "apiKey", in: "header", name: "x-api-key" } },
  methods: { apiKey: [{ scheme: "apiKeyAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
