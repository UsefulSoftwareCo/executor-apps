// Every request the hand-written tools make to Factory, and how their failures reach Executor (TDD D11–D13).
import { ProviderError } from "apps";
import { OpenapiResponseError } from "apps/contracts";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import { parseRefusal, regionOrigin, type Region } from "./spec.js";

/** The account a tool runs with: its key handle, which only the call's fetch turns into the key, and its region. */
export interface FactoryAccount {
  readonly token: string;
  readonly region: Region;
}

const Recovery = Schema.Struct({ action: Schema.String, instructions: Schema.String });

/** Factory refused the request: its status, code and words, as `parseRefusal` reads them. */
export class FactoryRefusal extends Schema.TaggedError<FactoryRefusal>()("FactoryRefusal", {
  status: Schema.Number,
  code: Schema.String,
  message: Schema.String,
  requestId: Schema.optional(Schema.String),
  recovery: Schema.optional(Recovery),
}) {}

/** No answer from Factory, or a 2xx body that isn't what Factory documents. */
export class FactoryUnreachable extends Schema.TaggedError<FactoryUnreachable>()("FactoryUnreachable", {
  message: Schema.String,
}) {}

/** A file over the 4 MiB the app moves itself (TDD D8); `recovery` names the link tool to use instead. */
export class FileTooLarge extends Schema.TaggedError<FileTooLarge>()("FileTooLarge", {
  message: Schema.String,
  recovery: Recovery,
}) {}

/** Input the app can't send: file content that isn't base64, a path outside the session's directory, or a foreign webhook host. */
export class InvalidInput extends Schema.TaggedError<InvalidInput>()("InvalidInput", {
  message: Schema.String,
}) {}

export type FactoryError = FactoryRefusal | FactoryUnreachable;
export type InputError = FileTooLarge | InvalidInput;

/** Query fields; undefined ones are left out. */
export type Query = Readonly<Record<string, string | number | boolean | undefined>>;

export class FactoryApi extends Context.Service<
  FactoryApi,
  {
    /** `path` is on the account's region host, or a full https URL on another Factory host. */
    readonly get: <A>(path: string, query: Query, answer: Schema.Codec<A>) => Effect.Effect<A, FactoryError>;
    readonly post: <A>(path: string, body: Schema.Json, answer: Schema.Codec<A>) => Effect.Effect<A, FactoryError>;
    /**
     * Sends a request without the key, to a presigned storage link or the automation webhook
     * receiver, and returns the body's bytes.
     */
    readonly withoutKey: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<Uint8Array, FactoryError>;
  }
>()("@executor.sh/factory/FactoryApi", {
  make: (account: FactoryAccount) =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const token = Redacted.make(account.token);
      const origin = regionOrigin(account.region);

      const refusal = (response: HttpClientResponse.HttpClientResponse) =>
        response.text.pipe(
          Effect.orElseSucceed(() => ""),
          Effect.flatMap((text) => Effect.fail(new FactoryRefusal(parseRefusal(response.status, text, account.region)))),
        );

      const send = <A>(request: HttpClientRequest.HttpClientRequest, answer: Schema.Codec<A>) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request.pipe(HttpClientRequest.bearerToken(token), HttpClientRequest.acceptJson));
          if (response.status < 200 || response.status >= 300) return yield* refusal(response);
          const body = yield* response.json;
          return yield* Schema.decodeUnknownEffect(answer)(body);
        }).pipe(
          Effect.catchTags({
            HttpClientError: (error) => Effect.fail(new FactoryUnreachable({ message: `Factory didn't answer: ${error.message}` })),
            SchemaError: (error) =>
              Effect.fail(new FactoryUnreachable({ message: `Factory answered ${request.url} with an unexpected body: ${error.message}` })),
          }),
        );

      // A path on the account's region host, or a full https URL on another Factory host.
      const url = (path: string, query: Query) => {
        const params = new URLSearchParams();
        for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, String(value));
        const search = params.toString();
        return `${path.startsWith("https://") ? "" : origin}${path}${search === "" ? "" : `?${search}`}`;
      };

      const withoutKey = (request: HttpClientRequest.HttpClientRequest) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request);
          if (response.status < 200 || response.status >= 300) return yield* refusal(response);
          return new Uint8Array(yield* response.arrayBuffer);
        }).pipe(
          Effect.catchTag("HttpClientError", (error) => Effect.fail(new FactoryUnreachable({ message: `Factory didn't answer: ${error.message}` }))),
          Effect.withSpan("factory_api.without_key", { attributes: { method: request.method } }),
        );

      return {
        withoutKey,
        get: (path, query, answer) => send(HttpClientRequest.get(url(path, query)), answer).pipe(Effect.withSpan("factory_api.get", { attributes: { path } })),
        post: (path, body, answer) =>
          send(HttpClientRequest.post(url(path, {})).pipe(HttpClientRequest.bodyJsonUnsafe(body)), answer).pipe(
            Effect.withSpan("factory_api.post", { attributes: { path } }),
          ),
      };
    }),
}) {
  static readonly layer = (account: FactoryAccount) => Layer.effect(this, this.make(account));
}

/** What a tool's handler gets from Executor for one call. */
export interface CallContext {
  readonly fetch: typeof globalThis.fetch;
  readonly signal: AbortSignal;
}

/**
 * Runs one tool's program with the account and the call's own fetch, which alone swaps the key
 * handle for the key. A refusal leaves as OpenapiResponseError, which Executor shows with Factory's
 * status, as it does for the generated tools (TDD D3).
 */
export const runTool = <A>(ctx: CallContext, account: FactoryAccount, program: Effect.Effect<A, FactoryError | InputError, FactoryApi>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.catchTags({
        FactoryRefusal: ({ status, code, message, recovery }) =>
          Effect.fail(
            recovery === undefined
              ? new OpenapiResponseError({ code: "FactoryRefusal", status, message })
              : new OpenapiResponseError({ code: "FactoryRefusal", status, message, recovery }),
          ),
        FactoryUnreachable: ({ message }) => Effect.fail(new ProviderError({ reason: "unavailable", upstream: { code: "unreachable", message } })),
        FileTooLarge: ({ message, recovery }) => Effect.fail(new OpenapiResponseError({ code: "FileTooLarge", status: 413, message, recovery })),
        InvalidInput: ({ message }) => Effect.fail(new OpenapiResponseError({ code: "InvalidInput", status: 400, message })),
      }),
      Effect.provide(FactoryApi.layer(account).pipe(Layer.provide(FetchHttpClient.layer))),
      Effect.provideService(FetchHttpClient.Fetch, ctx.fetch),
    ),
    { signal: ctx.signal },
  );
