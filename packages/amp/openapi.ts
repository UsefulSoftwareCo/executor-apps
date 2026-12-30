import { decodeJson, json, record, type AppCache, type JsonObject } from "apps";
import type { OpenapiToolNamesOptions } from "apps/openapi";

export const DOCUMENT_URL = "https://ampcode.com/api/v2/openapi.json";

// Amp's External API. A personal access token and a workspace application each fill their own
// security scheme, so every account gets exactly the operations its credential can call.
export const options = {
  source: { url: DOCUMENT_URL },
  allowedOrigin: "https://ampcode.com",
  securitySchemes: {
    "v2.PersonalAccessToken": { type: "http", scheme: "bearer" },
    "v2.OAuth2AppAuth": { type: "http", scheme: "bearer" },
  },
  methods: {
    accessToken: [{ scheme: "v2.PersonalAccessToken", field: "token", part: "value", prefix: "" }],
    clientCredentials: [{ scheme: "v2.OAuth2AppAuth", field: "access_token", part: "value", prefix: "" }],
  },
  oauth: [],
} satisfies OpenapiToolNamesOptions;

// Amp declares a required Content-Type header on every operation with a body. The tools always
// send JSON, so callers can leave it out.
export const parameterDefaults = { headers: { "Content-Type": "application/json" } };

// Generated tools keep an error's text only when the document declares that error with a `_tag`.
// Amp answers every error as { error: "<reason>" } and declares it without one, so the app tags
// both: each error schema in the document (loadDocument) and each error body (ampFetch).
const TAG = "AmpError";
const ERROR_SCHEMA = {
  type: "object",
  required: ["_tag", "message"],
  properties: {
    _tag: { type: "string", const: TAG },
    message: { type: "string", description: "Amp's reason for the error" },
    error: { type: "string" },
  },
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

export function declareErrors(document: Json): JsonObject {
  const components = isObject(document.components) ? document.components : {};
  const schemas = isObject(components.schemas) ? components.schemas : {};
  const ref = { $ref: "#/components/schemas/v2.ErrorResponse" };
  const paths = isObject(document.paths) ? document.paths : {};
  for (const item of Object.values(paths)) {
    for (const operation of Object.values(isObject(item) ? item : {})) {
      const responses = isObject(operation) && isObject(operation.responses) ? operation.responses : {};
      for (const [status, response] of Object.entries(responses)) {
        const media = isObject(response) && isObject(response.content) ? response.content["application/json"] : undefined;
        if (/^[45]\d\d$/.test(status) && isObject(media) && media.schema !== undefined) media.schema = ref;
      }
    }
  }
  return { ...document, components: { ...components, schemas: { ...schemas, "v2.ErrorResponse": ERROR_SCHEMA } } } as JsonObject;
}

// Keeps Amp's other headers, such as Retry-After, without those that describe the old body.
const withJson = (body: unknown, response: Response) => {
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "content-encoding", "content-range", "etag", "digest", "content-md5"]) headers.delete(name);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status: response.status, statusText: response.statusText, headers });
};

// The router downloads a URL source with the host's own fetch, so the app loads the document itself.
export const loadDocument = (cache: AppCache) =>
  cache.get({
    key: ["amp-openapi", DOCUMENT_URL],
    schema: record(json()),
    freshFor: "1 hour",
    load: async ({ fetch, signal }) =>
      declareErrors(await decodeJson(await fetch(DOCUMENT_URL, { signal }), record(json()))),
  });

export const ampFetch =
  (fetch: typeof globalThis.fetch): typeof globalThis.fetch =>
  async (input, init) => {
    const response = await fetch(input, init);
    if (response.ok || !response.headers.get("content-type")?.includes("json")) return response;
    const body: unknown = await response.clone().json().catch(() => undefined);
    return isObject(body) && typeof body.error === "string"
      ? withJson({ ...body, _tag: TAG, message: body.error }, response)
      : response;
  };
