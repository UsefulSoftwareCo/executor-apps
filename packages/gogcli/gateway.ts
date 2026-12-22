// The gog gateway's API v2 at gog.xapids.com, behind Cloudflare Access.
import { Context, Effect, Layer, Option, Schema } from "effect";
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

/** A gog run started in the background: the same arguments, with stdin left open when asked. */
export interface GogJob {
  readonly args: readonly string[];
  readonly files?: GogRun["files"];
  readonly stdin_b64?: string;
  readonly keep_stdin_open?: boolean;
}

const JobStarted = Schema.Struct({ job_id: Schema.String, started_at: Schema.String });
export type JobStarted = typeof JobStarted.Type;

/** A job's state and its output from the offsets asked for; `files` once it has ended. */
const JobState = Schema.Struct({
  job_id: Schema.String,
  running: Schema.Boolean,
  exit_code: Schema.NullOr(Schema.Number),
  started_at: Schema.String,
  ended_at: Schema.NullOr(Schema.String),
  stdout: Schema.String,
  stdout_bytes: Schema.Number,
  stdout_size: Schema.Number,
  stdout_truncated: Schema.Boolean,
  stderr: Schema.String,
  stderr_bytes: Schema.Number,
  stderr_size: Schema.Number,
  stderr_truncated: Schema.Boolean,
  files: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, size: Schema.Number, content_b64: Schema.String }))),
  files_truncated: Schema.optional(Schema.Boolean),
});
export type JobState = typeof JobState.Type;

const JobAck = Schema.Struct({ ok: Schema.Boolean });
export type JobAck = typeof JobAck.Type;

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

const retryAfter = Schema.decodeUnknownOption(Schema.FiniteFromString);

/** A non-2xx answer. `code` only when the body was the gateway's own JSON error. */
export class GatewayRefused extends Schema.TaggedError<GatewayRefused>()("GatewayRefused", {
  status: Schema.Number,
  code: Schema.optional(Schema.String),
  retryAfterSeconds: Schema.optional(Schema.Number),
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
    /** Start gog in the background and answer at once with the job's ID. */
    readonly startJob: (input: GogJob) => Effect.Effect<JobStarted, GatewayError>;
    readonly readJob: (input: { readonly jobId: string; readonly stdoutOffset: number; readonly stderrOffset: number }) => Effect.Effect<JobState, GatewayError>;
    readonly writeJobStdin: (input: { readonly jobId: string; readonly dataB64: Option.Option<string>; readonly close: boolean }) => Effect.Effect<JobAck, GatewayError>;
    /** Stop a job with SIGTERM, or SIGKILL with `kill`; `remove` also deletes it and its output. */
    readonly stopJob: (input: { readonly jobId: string; readonly kill: boolean; readonly remove: boolean }) => Effect.Effect<JobState, GatewayError>;
    readonly health: Effect.Effect<GatewayHealth, GatewayError>;
  }
>()("@executor.sh/gogcli/GogGateway", {
  make: Effect.gen(function* () {
    const access = yield* GatewayAccess;
    const client = yield* HttpClient.HttpClient;

    const unavailable = (operation: string) => (cause: unknown) =>
      new GatewayUnavailable({ operation, message: `the gog gateway could not complete ${operation}`, cause });

    // The status decides; the body is read only when it is the gateway's own error, because
    // Cloudflare replaces 502 and 504 bodies with its own text. Nothing is retried (TDD D6).
    const refused = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<never, GatewayRefused> => {
      const { status } = response;
      const retryAfterSeconds = Option.getOrUndefined(retryAfter(response.headers["retry-after"]));
      return HttpClientResponse.schemaBodyJson(GatewayErrorBody)(response).pipe(
        Effect.match({
          onFailure: () => ({ code: undefined, said: `gateway ${status}` }),
          onSuccess: ({ error }) => ({ code: error.code, said: `gateway ${status} ${error.code}: ${error.message}` }),
        }),
        Effect.flatMap(({ code, said }) => {
          const message =
            status === 504
              ? "gateway 504: the run passed timeoutSeconds; run it again with background: true"
              : status === 429 && retryAfterSeconds !== undefined
                ? `${said}; retry-after ${retryAfterSeconds} s`
                : said;
          return Effect.fail(new GatewayRefused({ status, code, retryAfterSeconds, message }));
        }),
      );
    };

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

    const job = (jobId: string) => `${base}/jobs/${encodeURIComponent(jobId)}`;

    return {
      run: Effect.fn("gog_gateway.run")(function* (input: GogRun) {
        yield* Effect.annotateCurrentSpan({ argCount: input.args.length, fileCount: input.files?.length ?? 0, stdin: input.stdin_b64 !== undefined });
        return yield* send("run", HttpClientRequest.post(`${base}/run`).pipe(HttpClientRequest.bodyJsonUnsafe(input)), GogRunOutput);
      }),
      startJob: Effect.fn("gog_gateway.start_job")(function* (input: GogJob) {
        yield* Effect.annotateCurrentSpan({ argCount: input.args.length, fileCount: input.files?.length ?? 0, stdin: input.stdin_b64 !== undefined });
        return yield* send("startJob", HttpClientRequest.post(`${base}/jobs`).pipe(HttpClientRequest.bodyJsonUnsafe(input)), JobStarted);
      }),
      readJob: Effect.fn("gog_gateway.read_job")(function* ({ jobId, stdoutOffset, stderrOffset }) {
        const request = HttpClientRequest.get(job(jobId)).pipe(
          HttpClientRequest.setUrlParams({ stdout_offset: String(stdoutOffset), stderr_offset: String(stderrOffset) }),
        );
        return yield* send("readJob", request, JobState);
      }),
      writeJobStdin: Effect.fn("gog_gateway.write_job_stdin")(function* ({ jobId, dataB64, close }) {
        const body = { ...Option.match(dataB64, { onNone: () => ({}), onSome: (data_b64) => ({ data_b64 }) }), close };
        return yield* send("writeJobStdin", HttpClientRequest.post(`${job(jobId)}/stdin`).pipe(HttpClientRequest.bodyJsonUnsafe(body)), JobAck);
      }),
      stopJob: Effect.fn("gog_gateway.stop_job")(function* ({ jobId, kill, remove }) {
        const request = HttpClientRequest.make("DELETE")(job(jobId)).pipe(
          // UrlParams omits undefined values, so each parameter goes only when asked for.
          HttpClientRequest.setUrlParams({ signal: kill ? "KILL" : undefined, remove: remove ? "true" : undefined }),
        );
        return yield* send("stopJob", request, JobState);
      }),
      health: send("health", HttpClientRequest.get(`${base}/health`), GatewayHealth).pipe(Effect.withSpan("gog_gateway.health")),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
