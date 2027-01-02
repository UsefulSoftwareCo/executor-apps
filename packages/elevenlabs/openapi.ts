import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// ElevenLabs' official OpenAPI document declares no security scheme: every operation takes an
// optional `xi-api-key` header parameter instead. Declare the scheme globally so the account's
// key is injected. document.ts removes that parameter so a model cannot supply its own key, and the
// redirect `GET /docs`. Both patches only add, so they cannot fail when ElevenLabs changes the document.
export const options = {
  source: { url: "https://api.elevenlabs.io/openapi.json" },
  allowedOrigin: "https://api.elevenlabs.io",
  baseUrl: "https://api.elevenlabs.io",
  securitySchemes: { xiApiKey: { type: "apiKey", in: "header", name: "xi-api-key" } },
  methods: { apiKey: [{ scheme: "xiApiKey", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  patches: [
    { op: "add", path: "/components/securitySchemes", value: { xiApiKey: { type: "apiKey", in: "header", name: "xi-api-key" } } },
    { op: "add", path: "/security", value: [{ xiApiKey: [] }] },
  ],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
