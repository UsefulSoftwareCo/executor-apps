// The wacli gateway's API v2 at wacli.xapids.com, behind Cloudflare Access.
import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

export const gatewayHost = "wacli.xapids.com";
const base = `https://${gatewayHost}/v2`;

/** One one-shot run: wacli's argv, and what the gateway feeds it. */
export interface RunInput {
  readonly args: readonly string[];
  readonly files?: readonly { readonly name: string; readonly content_b64: string }[];
  readonly stdin_b64?: string;
  readonly timeout_s?: number;
}

/** A finished run, as `POST /v2/run` answers for every exit code. */
const RunResult = Schema.Struct({
  request_id: Schema.String,
  exit_code: Schema.Number,
  stdout: Schema.String,
  stdout_truncated: Schema.Boolean,
  stderr: Schema.String,
  files: Schema.Array(Schema.Struct({ name: Schema.String, size: Schema.Number, content_b64: Schema.String })),
  files_truncated: Schema.Boolean,
  duration_ms: Schema.Number,
  sync_paused_ms: Schema.optional(Schema.Number),
});
export type RunResult = typeof RunResult.Type;

/** The gateway's health answer, any JSON object. */
const GatewayHealth = Schema.Record(Schema.String, Schema.Json);
export type GatewayHealth = typeof GatewayHealth.Type;

const GatewayErrorBody = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) });

/** The gateway's own JSON refusal. Executor prints code and status; message is the gateway's text. */
export class GatewayRefused extends Schema.TaggedError<GatewayRefused>()("GatewayRefused", {
  code: Schema.String,
  status: Schema.Number,
  message: Schema.String,
}) {}

/** Access refused the service token: a 401, or the gateway's 403 `caller_not_allowed`. */
export class GatewayAccessDenied extends Schema.TaggedError<GatewayAccessDenied>()("GatewayAccessDenied", {
  status: Schema.Number,
}) {}

/** A 504 or 524 that isn't the gateway's JSON: Cloudflare stopped waiting, and the run may go on. */
export class GatewayTimeout extends Schema.TaggedError<GatewayTimeout>()("GatewayTimeout", {
  status: Schema.Number,
}) {}

/**
 * No answer (no status; `cause` is what the call's fetch threw), any other answer that isn't the
 * gateway's JSON, or a 2xx body that isn't API v2.
 */
export class GatewayUnreachable extends Schema.TaggedError<GatewayUnreachable>()("GatewayUnreachable", {
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export type GatewayError = GatewayRefused | GatewayAccessDenied | GatewayTimeout | GatewayUnreachable;

/** The Cloudflare Access headers of the app's account. */
export class GatewayAccess extends Context.Service<GatewayAccess, { readonly headers: Readonly<Record<string, string>> }>()(
  "@executor.sh/wacli/GatewayAccess",
) {}

export class WacliGateway extends Context.Service<
  WacliGateway,
  {
    /** Runs wacli once. Succeeds for every exit code and returns the gateway's body as it came. */
    readonly run: (input: RunInput) => Effect.Effect<RunResult, GatewayError>;
    readonly health: Effect.Effect<GatewayHealth, GatewayError>;
  }
>()("@executor.sh/wacli/WacliGateway", {
  make: Effect.gen(function* () {
    const access = yield* GatewayAccess;
    const client = yield* HttpClient.HttpClient;

    // Cloudflare answers 401 itself and replaces 502 and 504 bodies, so only a body that decodes as
    // the gateway's own error is the gateway's refusal; otherwise the status decides.
    const refused = (status: number, body: unknown): GatewayError => {
      if (status === 401) return new GatewayAccessDenied({ status });
      if (Schema.is(GatewayErrorBody)(body)) {
        if (status === 403 && body.error.code === "caller_not_allowed") return new GatewayAccessDenied({ status });
        return new GatewayRefused({ code: body.error.code, status, message: body.error.message });
      }
      if (status === 504 || status === 524) return new GatewayTimeout({ status });
      return new GatewayUnreachable({ status });
    };

    // Decodes the answer to tell it from anything else, and returns the parsed body itself, so
    // fields a newer gateway adds stay in the result.
    const send = <A>(request: HttpClientRequest.HttpClientRequest, answer: Schema.Codec<A>): Effect.Effect<A, GatewayError> =>
      Effect.gen(function* () {
        const response = yield* client.execute(HttpClientRequest.setHeaders(request, access.headers));
        const body = yield* response.json.pipe(Effect.orElseSucceed(() => undefined));
        if (response.status < 200 || response.status >= 300) return yield* refused(response.status, body);
        if (!Schema.is(answer)(body)) return yield* new GatewayUnreachable({ status: response.status });
        return body;
      }).pipe(
        Effect.catchTag("HttpClientError", (error) =>
          Effect.fail(new GatewayUnreachable({ cause: Predicate.hasProperty(error.reason, "cause") ? error.reason.cause : error })),
        ),
      );

    return {
      run: Effect.fn("wacli_gateway.run")(function* (input: RunInput) {
        yield* Effect.annotateCurrentSpan({ argCount: input.args.length, fileCount: input.files?.length ?? 0 });
        return yield* send(HttpClientRequest.post(`${base}/run`).pipe(HttpClientRequest.bodyJsonUnsafe(input)), RunResult);
      }),
      health: send(HttpClientRequest.get(`${base}/health`), GatewayHealth).pipe(Effect.withSpan("wacli_gateway.health")),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
