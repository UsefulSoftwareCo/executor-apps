// The gog gateway's API v2 at gog.xapids.com, behind Cloudflare Access.
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export const gatewayHost = "gog.xapids.com";
const base = `https://${gatewayHost}/v2`;

/** One gog run: its arguments exactly as on a command line, and what the gateway feeds it. */
export interface GogRun {
  readonly args: readonly string[];
  /** Written into the run's folder, gog's working folder, before gog starts. */
  readonly files?: readonly { readonly name: string; readonly content_b64: string }[];
  readonly stdin_b64?: string;
  readonly timeout_s?: number;
}

const GogRunOutput = Schema.Struct({
  exit_code: Schema.Number,
  stdout: Schema.String,
  stderr: Schema.String,
  stdout_truncated: Schema.Boolean,
  files: Schema.Array(Schema.Struct({ name: Schema.String, size: Schema.Number, content_b64: Schema.String })),
  files_truncated: Schema.Boolean,
});
export type GogRunOutput = typeof GogRunOutput.Type;

/** The gateway's health answer: `gog_version` is checked, every other field passes through. */
const GatewayHealth = Schema.StructWithRest(Schema.Struct({ gog_version: Schema.NullOr(Schema.String) }), [
  Schema.Record(Schema.String, Schema.Json),
]);
export type GatewayHealth = typeof GatewayHealth.Type;

const GatewayErrorBody = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) });

/** A non-2xx answer. `code` only when the body was the gateway's own JSON error. */
export class GatewayRefused extends Schema.TaggedError<GatewayRefused>()("GatewayRefused", {
  status: Schema.Number,
  code: Schema.optional(Schema.String),
  message: Schema.String,
}) {}

/** No answer, or a 2xx body that is not API v2. */
export class GatewayUnavailable extends Schema.TaggedError<GatewayUnavailable>()("GatewayUnavailable", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export type GatewayError = GatewayRefused | GatewayUnavailable;

/** The Cloudflare Access headers of the account a call uses. */
export class GatewayAccess extends Context.Service<GatewayAccess, { readonly headers: Readonly<Record<string, string>> }>()(
  "@executor.sh/gogcli/GatewayAccess",
) {}

export class GogGateway extends Context.Service<
  GogGateway,
  {
    /** Run gog. Succeeds for every exit code gog returns. */
    readonly run: (input: GogRun) => Effect.Effect<GogRunOutput, GatewayError>;
    readonly health: Effect.Effect<GatewayHealth, GatewayError>;
  }
>()("@executor.sh/gogcli/GogGateway", {
  make: Effect.gen(function* () {
    const access = yield* GatewayAccess;
    const client = yield* HttpClient.HttpClient;

    const unavailable = (operation: string) => (cause: unknown) =>
      new GatewayUnavailable({ operation, message: `the gog gateway could not complete ${operation}`, cause });

    // The status decides; the body is read only when it is the gateway's own error, because
    // Cloudflare replaces some error bodies with its own text.
    const refused = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<never, GatewayRefused> =>
      HttpClientResponse.schemaBodyJson(GatewayErrorBody)(response).pipe(
        Effect.match({
          onFailure: () => new GatewayRefused({ status: response.status, message: `gateway ${response.status}` }),
          onSuccess: ({ error }) =>
            new GatewayRefused({ status: response.status, code: error.code, message: `gateway ${response.status} ${error.code}: ${error.message}` }),
        }),
        Effect.flatMap(Effect.fail),
      );

    const send = <S extends Schema.Top & { readonly DecodingServices: never }>(
      operation: string,
      request: HttpClientRequest.HttpClientRequest,
      schema: S,
    ): Effect.Effect<S["Type"], GatewayError> =>
      client.execute(HttpClientRequest.setHeaders(request, access.headers)).pipe(
        Effect.mapError(unavailable(operation)),
        Effect.flatMap((response): Effect.Effect<S["Type"], GatewayError> =>
          response.status >= 200 && response.status < 300
            ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(Effect.mapError(unavailable(operation)))
            : refused(response),
        ),
      );

    return {
      run: Effect.fn("gog_gateway.run")(function* (input: GogRun) {
        yield* Effect.annotateCurrentSpan({ argCount: input.args.length, fileCount: input.files?.length ?? 0, stdin: input.stdin_b64 !== undefined });
        return yield* send("run", HttpClientRequest.post(`${base}/run`).pipe(HttpClientRequest.bodyJsonUnsafe(input)), GogRunOutput);
      }),
      health: send("health", HttpClientRequest.get(`${base}/health`), GatewayHealth).pipe(Effect.withSpan("gog_gateway.health")),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
