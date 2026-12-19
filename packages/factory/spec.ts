// Factory's public OpenAPI document, rewritten so agents read Factory's own refusals (TDD D2, D3).
import { decodeJson, json, record, type AppCache, type JsonObject, type JsonValue } from "apps";
import { Option, Schema } from "effect";
import { notes } from "./notes.ts";

export const specUrl = "https://api.factory.ai/api/v0/openapi.json";

/** Changes whenever `rewriteSpec` does, so a deploy never serves a rewrite cached by an older one. */
export const REWRITE_VERSION = 2;

/** `ctx.cache` refuses entries over 2 MB; failing here names the cause instead. */
const maxRewrittenBytes = 1_800_000;

export type Region = "us" | "eu";

/** `us` or `eu` in any case; blank means US. */
export const parseRegion = (field: string | undefined): Region | undefined => {
  const value = (field ?? "").trim().toLowerCase();
  return value === "" || value === "us" ? "us" : value === "eu" ? "eu" : undefined;
};

export const regionHost = (region: Region) => (region === "eu" ? "api.eu.factory.ai" : "api.factory.ai");
export const regionOrigin = (region: Region) => `https://${regionHost(region)}`;

/** POSTs that only read. Every other non-GET operation is a mutation. */
export const readOnlyPosts = ["searchSessions", "getAutomationHealth", "verifyActAsGrant"] as const;

/** Every status a Factory refusal is declared with, on every operation. */
export const refusalStatuses = [400, 401, 402, 403, 404, 405, 409, 410, 413, 415, 422, 424, 429, 451, 500, 502, 503, 504] as const;

export const refusalTag = "FactoryRefusal";

const refusalSchema: JsonObject = {
  type: "object",
  description: "Factory refused the request.",
  required: ["_tag", "message", "status", "code"],
  properties: {
    _tag: { type: "string", const: refusalTag },
    message: { type: "string", description: "Factory's status, code and reason" },
    status: { type: "integer" },
    code: { type: "string", description: "Factory's machine-readable code, or http_<status>" },
    requestId: { type: "string" },
    recovery: {
      type: "object",
      required: ["action", "instructions"],
      properties: { action: { type: "string" }, instructions: { type: "string" } },
    },
  },
};

const refusalResponse: JsonObject = {
  description: "Factory refused the request.",
  content: { "application/json": { schema: { $ref: `#/components/schemas/${refusalTag}` } } },
};

const httpMethods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

const isJsonObject = Schema.is(Schema.JsonObject);
const objectAt = (value: JsonValue | undefined): JsonObject => (isJsonObject(value) ? value : {});

/** A summary with a note appended; Executor shows an operation's summary as its tool's description (research P5). */
const withNote = (summary: JsonValue | undefined, note: string) => {
  const text = Schema.is(Schema.String)(summary) ? summary.trim() : "";
  return text === "" ? note : `${text.replace(/\.?$/, ".")} ${note}`;
};

/**
 * The operation with one FactoryRefusal for each refusal status in place of its 4xx and 5xx
 * responses, and its note from notes.ts appended to the summary.
 */
const rewriteOperation = (operation: JsonObject): JsonObject => {
  const kept = Object.entries(objectAt(operation.responses)).filter(([status]) => !/^[45]\d\d$/.test(status));
  const note = Schema.is(Schema.String)(operation.operationId) ? notes[operation.operationId] : undefined;
  const noted = note === undefined ? operation : { ...operation, summary: withNote(operation.summary, note) };
  return {
    ...noted,
    responses: Object.fromEntries([...kept, ...refusalStatuses.map((status) => [String(status), refusalResponse] as const)]),
  };
};

/** The operationIds of `document`. */
const operationIds = (document: JsonObject) =>
  Object.values(objectAt(document.paths)).flatMap((item) =>
    Object.entries(objectAt(item)).flatMap(([method, operation]) => {
      const id = httpMethods.has(method) ? objectAt(operation).operationId : undefined;
      return Schema.is(Schema.String)(id) ? [id] : [];
    }),
  );

/** Notes whose operationId Factory's spec no longer has, so a rename at Factory shows up. */
export const unmatchedNotes = (document: JsonObject) => {
  const present = new Set(operationIds(document));
  return Object.keys(notes).filter((operationId) => !present.has(operationId));
};

/**
 * Factory's spec with every error response declared as FactoryRefusal. Executor shows an error's
 * text only for a declared status whose JSON schema requires `_tag` (research P1); Factory's own
 * error schemas have none, and its 413s use `oneOf` and `text/plain`.
 */
export const rewriteSpec = (document: JsonObject): JsonObject => {
  const paths = Object.fromEntries(
    Object.entries(objectAt(document.paths)).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(objectAt(item)).map(([method, operation]) =>
          httpMethods.has(method) && isJsonObject(operation) ? [method, rewriteOperation(operation)] : [method, operation],
        ),
      ),
    ]),
  );
  const components = objectAt(document.components);
  const rewritten: JsonObject = {
    ...document,
    paths,
    components: { ...components, schemas: { ...objectAt(components.schemas), [refusalTag]: refusalSchema } },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(rewritten)).length;
  if (bytes > maxRewrittenBytes)
    throw new Error(`Factory's rewritten OpenAPI document is ${bytes} bytes, over the ${maxRewrittenBytes} the app caches`);
  return rewritten;
};

/** Factory's spec, rewritten and kept in the app's cache for an hour. The spec is public, so all accounts share it. */
export const loadSpec = (cache: AppCache) =>
  cache.get({
    key: ["factory-openapi", REWRITE_VERSION],
    schema: record(json()),
    freshFor: "1 hour",
    staleFor: "1 day",
    load: async ({ fetch, signal }) => rewriteSpec(await decodeJson(await fetch(specUrl, { signal }), record(json()))),
  });

/** A Factory refusal as agents read it: the body FactoryRefusal declares. */
export interface Refusal {
  readonly _tag: typeof refusalTag;
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly requestId: string | undefined;
  readonly recovery: { readonly action: string; readonly instructions: string } | undefined;
}

/** Every refusal body Factory sends, as far as the app reads it (research P2). Unknown fields are ignored. */
const RefusalBody = Schema.Struct({
  detail: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  requestId: Schema.optional(Schema.String),
  error: Schema.optional(
    Schema.Union([Schema.String, Schema.Struct({ code: Schema.optional(Schema.String), message: Schema.optional(Schema.String) })]),
  ),
  errors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        code: Schema.optional(Schema.String),
        message: Schema.optional(Schema.String),
        path: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
      }),
    ),
  ),
});
type RefusalBody = typeof RefusalBody.Type;

const decodeRefusalBody = Schema.decodeUnknownOption(Schema.fromJsonString(RefusalBody));

/** Text of a page that isn't JSON, such as the HTML 404 of an unknown route, cut to 200 characters. */
const plainText = (text: string) =>
  text
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

const filled = (text: string | undefined) => (text === undefined || text.trim() === "" ? undefined : text.trim());

/** Validation's reason: Factory's summary, then the first field and its problem. */
const validationReason = (body: RefusalBody) => {
  const first = body.errors?.[0];
  if (filled(first?.message) === undefined) return undefined;
  const field = first?.path?.join(".");
  return `${filled(body.message) ?? "Invalid request."} ${field === undefined || field === "" ? "" : `${field}: `}${first?.message}`;
};

const nestedError = (body: RefusalBody) => (Schema.is(Schema.String)(body.error) ? { message: body.error } : body.error);

const maxMessageLength = 4000;

/** Factory's 451: the organization lives in the other region. */
const regionRecovery = (region: Region) => {
  const other = region === "eu" ? "US" : "EU";
  return {
    action: `Reconnect this account with Region: ${other}.`,
    instructions: `Factory hosts this organization in its ${other} region, so this account's region setting is wrong.`,
  };
};

/**
 * Factory's refusal in one shape, from any of its bodies: problem details (`detail`, `code`), a
 * nested `error: {code, message}`, validation's `{message, errors[]}`, or text and HTML (research P2).
 */
export const parseRefusal = (status: number, text: string, region: Region): Refusal => {
  const body = Option.getOrUndefined(decodeRefusalBody(text));
  const nested = body === undefined ? undefined : nestedError(body);
  const code = filled(body?.code) ?? filled(nested?.code) ?? filled(body?.errors?.[0]?.code) ?? `http_${status}`;
  const reason =
    body === undefined
      ? filled(plainText(text))
      : (filled(body.detail) ?? filled(nested?.message) ?? validationReason(body) ?? filled(body.message));
  return {
    _tag: refusalTag,
    status,
    code,
    message: `Factory answered ${status} ${code}: ${reason ?? "no reason given"}`.slice(0, maxMessageLength),
    requestId: filled(body?.requestId),
    recovery: status === 451 ? regionRecovery(region) : undefined,
  };
};

/**
 * The call's fetch, with every refusal rewritten into the FactoryRefusal body the spec declares.
 * Successful answers pass through untouched.
 */
export const refusalFetch =
  (fetch: typeof globalThis.fetch, region: Region): typeof globalThis.fetch =>
  async (input, init) => {
    const response = await fetch(input, init);
    if (response.ok) return response;
    const refusal = parseRefusal(response.status, await response.text(), region);
    return new Response(JSON.stringify(refusal), {
      status: response.status,
      statusText: response.statusText,
      headers: { "content-type": "application/json" },
    });
  };
