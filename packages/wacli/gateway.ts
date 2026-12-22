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

/** One background run: wacli's argv, and what the gateway feeds it. */
export interface JobInput {
  readonly args: readonly string[];
  readonly files?: readonly { readonly name: string; readonly content_b64: string }[];
  readonly stdin_b64?: string;
  readonly keep_stdin_open?: boolean;
}

/** `POST /v2/jobs`: the job started. */
const JobStarted = Schema.Struct({ request_id: Schema.String, job_id: Schema.String, started_at: Schema.String });
export type JobStarted = typeof JobStarted.Type;

/**
 * A job's state and its output from the offsets asked for. Only the fields every snapshot has are
 * checked; `exit_code`, `files` and the rest pass through as the gateway sent them.
 */
const JobSnapshot = Schema.Struct({ request_id: Schema.String, job_id: Schema.String, running: Schema.Boolean });
export type JobSnapshot = typeof JobSnapshot.Type;

/** `POST /v2/jobs/<id>/stdin`: the bytes were written. */
const JobAck = Schema.Struct({ request_id: Schema.String, ok: Schema.Boolean });
export type JobAck = typeof JobAck.Type;

/** The gateway's health answer, any JSON object. */
const GatewayHealth = Schema.Record(Schema.String, Schema.Json);
export type GatewayHealth = typeof GatewayHealth.Type;

const GatewayErrorBody = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String, limit: Schema.optional(Schema.String) }),
});

/**
 * The gateway's own JSON refusal. Executor prints code, status and limit; message is the gateway's
 * text. A 429 names the limit it hit: `per_minute`, `in_flight` or `runner_busy`.
 */
export class GatewayRefused extends Schema.TaggedError<GatewayRefused>()("GatewayRefused", {
  code: Schema.String,
  status: Schema.Number,
  message: Schema.String,
  limit: Schema.optional(Schema.String),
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
    /** Starts wacli as a background job; `timeout_s` doesn't apply. */
    readonly startJob: (input: JobInput) => Effect.Effect<JobStarted, GatewayError>;
    readonly readJob: (input: { readonly job_id: string; readonly stdout_offset: number; readonly stderr_offset: number }) => Effect.Effect<JobSnapshot, GatewayError>;
    readonly jobStdin: (input: { readonly job_id: string; readonly data_b64?: string; readonly close: boolean }) => Effect.Effect<JobAck, GatewayError>;
    /** Signals the job (TERM unless KILL) and, with `remove`, drops its output. */
    readonly stopJob: (input: { readonly job_id: string; readonly signal: "TERM" | "KILL"; readonly remove: boolean }) => Effect.Effect<JobSnapshot, GatewayError>;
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
        const { code, message, limit } = body.error;
        return new GatewayRefused({ code, status, message, ...(limit === undefined ? {} : { limit }) });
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

    const job = (id: string) => `${base}/jobs/${encodeURIComponent(id)}`;

    return {
      run: Effect.fn("wacli_gateway.run")(function* (input: RunInput) {
        yield* Effect.annotateCurrentSpan({ argCount: input.args.length, fileCount: input.files?.length ?? 0 });
        return yield* send(HttpClientRequest.post(`${base}/run`).pipe(HttpClientRequest.bodyJsonUnsafe(input)), RunResult);
      }),
      startJob: Effect.fn("wacli_gateway.start_job")(function* (input: JobInput) {
        yield* Effect.annotateCurrentSpan({ argCount: input.args.length, fileCount: input.files?.length ?? 0 });
        return yield* send(HttpClientRequest.post(`${base}/jobs`).pipe(HttpClientRequest.bodyJsonUnsafe(input)), JobStarted);
      }),
      readJob: Effect.fn("wacli_gateway.read_job")(function* ({ job_id, stdout_offset, stderr_offset }) {
        const query = new URLSearchParams({ stdout_offset: String(stdout_offset), stderr_offset: String(stderr_offset) });
        return yield* send(HttpClientRequest.get(`${job(job_id)}?${query}`), JobSnapshot);
      }),
      jobStdin: Effect.fn("wacli_gateway.job_stdin")(function* ({ job_id, data_b64, close }) {
        // JSON leaves data_b64 out when it is undefined.
        return yield* send(HttpClientRequest.post(`${job(job_id)}/stdin`).pipe(HttpClientRequest.bodyJsonUnsafe({ data_b64, close })), JobAck);
      }),
      stopJob: Effect.fn("wacli_gateway.stop_job")(function* ({ job_id, signal, remove }) {
        const query = new URLSearchParams({ ...(signal === "KILL" ? { signal } : {}), ...(remove ? { remove: "true" } : {}) }).toString();
        return yield* send(HttpClientRequest.delete(query === "" ? job(job_id) : `${job(job_id)}?${query}`), JobSnapshot);
      }),
      health: send(HttpClientRequest.get(`${base}/health`), GatewayHealth).pipe(Effect.withSpan("wacli_gateway.health")),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
