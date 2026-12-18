// How every UniFi call reaches the API. UniFiConnector sees each response before the framework
// reads it, so it hides credentials in read results and reshapes UniFi's error bodies, and it runs
// reveal.get, the one read that skips the hiding after an approval. The framework calls Promises:
// uniFiFetch and revealRouter run the Effect program at that boundary, with the framework's fetch.
import { json, jsonSchema, ProviderError, query, router } from "apps";
import { always } from "apps/operations/approval";
import { Clock, Context, Data, Effect, Layer, Match, Option, Predicate, Schema } from "effect";
import { declaredErrorStatuses } from "./document.ts";

/** The UniFi APIs this app mounts. */
export type Api = "siteManager" | "network" | "protect" | "innerspace" | "mobility";

/** The applications reveal.get reads. */
const RevealApplication = Schema.Literals(["network", "protect"]);

/** The framework's fetch failed before UniFi answered, or while its body was read. */
export class UpstreamUnreachable extends Data.TaggedError("UpstreamUnreachable")<{ readonly cause: unknown }> {}

/** UniFi refused reveal.get's read: its status, Executor's reason for that status, and UniFi's message. */
export class RevealRefused extends Data.TaggedError("RevealRefused")<{
  readonly status: number;
  readonly reason: ProviderError["reason"];
  readonly message: string;
}> {}

/** reveal.get's answer wasn't JSON. */
export class RevealUnreadable extends Data.TaggedError("RevealUnreadable")<{ readonly status: number }> {}

/** The fetch the framework gives each call. It seals the account's key to the provider's hosts, so every request goes through it. */
export class Upstream extends Context.Service<
  Upstream,
  { readonly send: (request: { readonly url: string | URL | Request; readonly init?: RequestInit }) => Effect.Effect<Response, UpstreamUnreachable> }
>()("@executor.sh/unifi/Upstream") {
  static readonly layer = (fetch: typeof globalThis.fetch) =>
    Layer.succeed(this, {
      send: ({ url, init }) => Effect.tryPromise({ try: () => fetch(url, init), catch: (cause) => new UpstreamUnreachable({ cause }) }),
    });
}

/**
 * Credentials that read results hide: a GET whose path matches gets each listed key, at any depth,
 * set to "<hidden>". Writes that create a credential return it, because the caller asked for it.
 */
const hiddenFields: readonly { api: Api; path: RegExp; keys: readonly string[] }[] = [
  { api: "network", path: /\/wifi\/broadcasts(\/|$)/, keys: ["passphrase"] },
  { api: "network", path: /\/hotspot\/guests(\/|$)/, keys: ["password"] },
  { api: "network", path: /\/hotspot\/vouchers(\/|$)/, keys: ["code"] },
  { api: "protect", path: /\/cameras\/[^/]+\/rtsps-stream$/, keys: ["high", "medium", "low", "package"] },
];

const hide = (value: unknown, keys: ReadonlySet<string>): unknown => {
  if (Array.isArray(value)) return value.map((item) => hide(item, keys));
  if (!Predicate.isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, keys.has(key) && !Predicate.isObjectOrArray(item) && !Predicate.isNull(item) ? "<hidden>" : hide(item, keys)]),
  );
};

/** UniFi's error bodies: Network's { statusName, code, message }, api.ui.com's { code, message }. */
const ErrorBody = Schema.Struct({
  message: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  statusName: Schema.optional(Schema.String),
});
const decodeErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody));
const decodeJsonBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeRevealed = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const requestUrl = (url: string | URL | Request) => new URL(Predicate.isString(url) ? url : url instanceof URL ? url.href : url.url);
const requestMethod = (url: string | URL | Request, init?: RequestInit) =>
  (init?.method ?? (url instanceof Request ? url.method : "GET")).toUpperCase();

const isJson = (response: Response) => /^application\/(?:[\w.-]+\+)?json\b/i.test(response.headers.get("content-type") ?? "");
const nonEmpty = (value: string | undefined) => (value === undefined || value === "" ? undefined : value);
const readText = (response: Response) =>
  Effect.tryPromise({ try: () => response.text(), catch: (cause) => new UpstreamUnreachable({ cause }) });
const jsonResponse = (body: unknown, response: Response, status = response.status) => {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status, statusText: response.statusText, headers });
};
const textResponse = (text: string | null, response: Response, status = response.status) =>
  new Response(text, { status, statusText: response.statusText, headers: response.headers });

const connectorApis: ReadonlySet<Api> = new Set(["network", "protect", "innerspace"]);

/** Seconds to wait before retrying a 429: Retry-After in seconds or as a date, else the body's "retry after 5.37s". */
const retryAfterSeconds = (response: Response, message: string | undefined, now: number) => {
  const header = response.headers.get("retry-after")?.trim();
  if (header !== undefined && /^\d+$/.test(header)) return Math.max(1, Number(header));
  const date = header === undefined ? NaN : Date.parse(header);
  if (Number.isFinite(date)) return Math.max(1, Math.ceil((date - now) / 1000));
  const stated = message?.match(/retry after\s+(\d+(?:\.\d+)?)\s*s/i)?.[1];
  return stated === undefined ? undefined : Math.max(1, Math.ceil(Number(stated)));
};

/** Executor's reason for a status UniFi refused reveal.get with. */
const refusalReason = (status: number): ProviderError["reason"] =>
  Match.value(status).pipe(
    Match.when(401, () => "unauthorized" as const),
    Match.when(429, () => "rate_limited" as const),
    Match.when((code) => code === 408 || code >= 500, () => "unavailable" as const),
    Match.orElse(() => "rejected" as const),
  );

export class UniFiConnector extends Context.Service<
  UniFiConnector,
  {
    /** Sends one router request and rewrites UniFi's answer before the framework reads it. */
    readonly send: (request: {
      readonly api: Api;
      readonly url: string | URL | Request;
      readonly init?: RequestInit;
    }) => Effect.Effect<Response, UpstreamUnreachable>;
    /** reveal.get: one Network or Protect read under /integration, returned in full. */
    readonly reveal: (request: {
      readonly key: string;
      readonly consoleId: string;
      readonly application: typeof RevealApplication.Type;
      readonly path: string;
      readonly signal?: AbortSignal;
    }) => Effect.Effect<Schema.Json, RevealRefused | RevealUnreadable | UpstreamUnreachable>;
  }
>()("@executor.sh/unifi/UniFiConnector", {
  make: Effect.gen(function* () {
    const upstream = yield* Upstream;

    /**
     * The message for a UniFi error response on a declared status. Network and api.ui.com state a
     * reason; the connector answers a bare text/plain 404 when the application isn't installed or running.
     */
    const errorMessage = Effect.fn("unifi.errorMessage")(function* (api: Api, response: Response) {
      const text = yield* readText(response);
      const body = isJson(response) ? decodeErrorBody(text) : Option.none();
      const stated = Option.flatMapNullishOr(body, (b) => nonEmpty(b.message));
      const code = Option.match(body, {
        onNone: () => "",
        onSome: (b) => [b.statusName, b.code].filter((part) => nonEmpty(part) !== undefined).join(", "),
      });
      const reason = Option.map(stated, (message) => (code === "" ? message : `${message} (${code})`));
      const connector = connectorApis.has(api);
      if (response.status === 429) {
        const seconds = retryAfterSeconds(response, Option.getOrUndefined(stated), yield* Clock.currentTimeMillis);
        const limit = connector ? "The Cloud Connector allows 100 requests a minute per console" : "UniFi's Site Manager API limits requests per minute";
        const wait = seconds === undefined ? "about a minute" : `${seconds} second${seconds === 1 ? "" : "s"}`;
        return `${Option.getOrElse(reason, () => "Rate limit exceeded (rate_limit)")}. ${limit}; retry after ${wait}.`;
      }
      if (response.status === 408)
        return `${Option.getOrElse(reason, () => "Device connection timeout")}. The console didn't answer within the Cloud Connector's 25 seconds; check that it is online in siteManager.hostsSites.listHosts, then retry.`;
      if (Option.isSome(reason)) return reason.value;
      if (connector && response.status === 404 && (response.headers.get("content-type") ?? "").startsWith("text/plain"))
        return `${api} isn't installed or running on this console (the Cloud Connector answered 404). siteManager.hostsSites.listHosts shows each console's applications under reportedState.controllers.`;
      return `UniFi answered HTTP ${response.status} without a readable error message.`;
    });

    /**
     * 401, 403 and 5xx keep their status. The framework adds an error's detail to its message only in
     * the { error: { code, message } } shape, so a 403 would otherwise read "could not identify the cause".
     */
    const nestedError = Effect.fn("unifi.nestedError")(function* (response: Response) {
      const text = yield* readText(response);
      return Option.match(
        Option.filter(decodeErrorBody(text), (body) => nonEmpty(body.code) !== undefined),
        {
          onNone: () => textResponse(text, response),
          onSome: (body) => jsonResponse({ error: { code: body.code, ...(body.message === undefined ? {} : { message: body.message }) } }, response),
        },
      );
    });

    const send = Effect.fn("unifi.send")(function* ({ api, url, init }: { readonly api: Api; readonly url: string | URL | Request; readonly init?: RequestInit }) {
      const response = yield* upstream.send({ url, init });
      // document.ts declares these statuses as UniFiError on every operation, so Executor shows the message.
      if (declaredErrorStatuses.includes(response.status))
        return jsonResponse({ _tag: "UniFiError", message: yield* errorMessage(api, response) }, response);
      if (!response.ok) return isJson(response) ? yield* nestedError(response) : response;
      if (requestMethod(url, init) !== "GET") {
        // Network answers its deletes with 200, a JSON content type and an empty body, which the
        // framework can't parse. An empty success body means there is nothing to return.
        if (response.status === 204) return response;
        const text = yield* readText(response);
        return text.trim() === "" ? textResponse(null, response, 204) : textResponse(text, response);
      }
      const path = requestUrl(url).pathname;
      const rule = hiddenFields.find((r) => r.api === api && r.path.test(path));
      if (rule === undefined || !isJson(response)) return response;
      const text = yield* readText(response);
      // A body that isn't JSON passes on unchanged; the framework fails to parse it without showing it.
      return Option.match(decodeJsonBody(text), {
        onNone: () => textResponse(text, response),
        onSome: (body) => jsonResponse(hide(body, new Set(rule.keys)), response),
      });
    });

    const reveal = Effect.fn("unifi.reveal")(function* ({ key, consoleId, application, path, signal }: {
      readonly key: string;
      readonly consoleId: string;
      readonly application: typeof RevealApplication.Type;
      readonly path: string;
      readonly signal?: AbortSignal;
    }) {
      const response = yield* upstream.send({
        url: `https://api.ui.com/v1/connector/consoles/${encodeURIComponent(consoleId)}/proxy/${application}/integration${path}`,
        init: { signal, headers: { "X-API-Key": key, accept: "application/json" } },
      });
      if (!response.ok)
        return yield* new RevealRefused({ status: response.status, reason: refusalReason(response.status), message: yield* errorMessage(application, response) });
      const text = yield* readText(response);
      if (text.trim() === "") return null;
      return yield* decodeRevealed(text).pipe(Effect.mapError(() => new RevealUnreadable({ status: response.status })));
    });

    return { send, reveal };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

/** Runs `program` for one call with the framework's `fetch`; a fetch failure rejects as the framework's own error. */
const runCall = <A>(program: Effect.Effect<A, ProviderError | UpstreamUnreachable, UniFiConnector>, fetch: typeof globalThis.fetch) =>
  Effect.runPromise(
    program.pipe(
      // The framework classifies its own fetch failures, such as a refused host, so they pass through as thrown.
      Effect.catchTag("UpstreamUnreachable", (error) => Effect.die(error.cause)),
      Effect.provide(UniFiConnector.layer.pipe(Layer.provide(Upstream.layer(fetch)))),
    ),
  );

/** Wraps `base` for one API's router, rewriting responses before the framework reads them. */
export const uniFiFetch =
  (base: typeof fetch, api: Api): typeof fetch =>
  (url, init) =>
    runCall(
      Effect.gen(function* () {
        const connector = yield* UniFiConnector;
        return yield* connector.send({ api, url, init });
      }),
      base,
    );

/**
 * reveal.get's path: under the application's /v1/, with no dot segment or backslash in any spelling
 * that could climb out of /integration to the private API, which returns credentials unhidden.
 */
export const revealPathPattern = String.raw`^/v1/(?!.*(?:\.\.|%2[eE]|%5[cC]|\\))[^\s#]*$`;

const RevealInput = Schema.Struct({ consoleId: Schema.String, application: RevealApplication, path: Schema.String });

/** reveal.get: one connector read returned in full, credentials included, after a person approves it. */
export const revealRouter = (key: string) =>
  router(
    {
      get: query(
        {
          description:
            "Read one Network or Protect path in full, without hiding WiFi passphrases, guest passwords, voucher codes or camera stream URLs. path is the part after /integration, such as /v1/sites/{siteId}/wifi/broadcasts/{id}. Every call asks a person for approval.",
          // One JSON Schema for the whole input: field-level jsonSchema() helpers render as unknown.
          input: jsonSchema({
            type: "object",
            properties: {
              consoleId: { type: "string", minLength: 1, description: "The id of a host from siteManager.hostsSites.listHosts." },
              application: { type: "string", enum: ["network", "protect"] },
              path: { type: "string", pattern: revealPathPattern, description: "Starts with /v1/; may end in a query string." },
            },
            required: ["consoleId", "application", "path"],
            additionalProperties: false,
          }),
          output: json(),
          approval: always(),
        },
        ({ fetch, signal }, input) =>
          runCall(
            Effect.gen(function* () {
              // The host validated input against the JSON Schema above; this gives it its type.
              const { consoleId, application, path } = yield* Schema.decodeUnknownEffect(RevealInput)(input).pipe(Effect.orDie);
              const connector = yield* UniFiConnector;
              return yield* connector.reveal({ key, consoleId, application, path, signal });
            }).pipe(
              Effect.tapError((error) => Effect.logWarning("unifi.reveal failed", error)),
              Effect.catchTags({
                RevealRefused: ({ status, reason, message }) => Effect.fail(new ProviderError({ reason, status, upstream: { code: status, message } })),
                RevealUnreadable: ({ status }) => Effect.fail(new ProviderError({ reason: "unavailable", status })),
              }),
            ),
            fetch,
          ),
      ),
    },
    { title: "Reveal", description: "One Network or Protect read with credentials shown, after approval." },
  );
