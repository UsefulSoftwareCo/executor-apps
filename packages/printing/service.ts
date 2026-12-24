// The print service's API v1 at printing.xapids.com, behind Cloudflare Access.
import { ProviderError } from "apps";
import { Context, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export const serviceHost = "printing.xapids.com";
const base = `https://${serviceHost}/v1`;

const PrinterState = Schema.Literals(["ready", "printing", "out of paper", "stopped", "unreachable"]);

/** The printer as the service last read it. */
const Status = Schema.Struct({
  state: PrinterState,
  reasons: Schema.Array(Schema.String),
  toner: Schema.Array(Schema.Struct({ colour: Schema.String, percent: Schema.Number })),
  queuedJobs: Schema.Number,
  readAt: Schema.String,
});
export type Status = typeof Status.Type;

/** What status answers when Cloudflare finds no running cloudflared on Fleet 1. */
export type Offline = { readonly state: "print service offline" };

/** The deployed tree and Node version; any other field passes through. */
const Health = Schema.StructWithRest(Schema.Struct({ tree: Schema.String, node: Schema.String }), [Schema.Record(Schema.String, Schema.Json)]);
export type Health = typeof Health.Type;

/** A print's answer: `printed` is checked; the job, refusal or printer state pass through as the service wrote them. */
const PrintAnswer = Schema.StructWithRest(Schema.Struct({ printed: Schema.Boolean }), [Schema.Record(Schema.String, Schema.Json)]);
export type PrintAnswer = typeof PrintAnswer.Type;

/** What agents pass to print. */
export interface PrintInput {
  readonly file: { readonly name: string; readonly base64: string };
  readonly requestedBy: string;
  readonly copies?: number | undefined;
  readonly colour?: string | undefined;
  readonly check?: boolean | undefined;
}

/** Job records pass through as the service wrote them. */
const JobRecord = Schema.Record(Schema.String, Schema.Json);

const JobList = Schema.Struct({ jobs: Schema.Array(JobRecord) });
export type JobList = typeof JobList.Type;

/** A cancel's answer: `cancelled` is checked; the job or refusal pass through. */
const CancelAnswer = Schema.StructWithRest(Schema.Struct({ cancelled: Schema.Boolean }), [Schema.Record(Schema.String, Schema.Json)]);
export type CancelAnswer = typeof CancelAnswer.Type;

const ErrorBody = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) });

/**
 * The call failed: a non-2xx answer, no answer, or a body that isn't API v1. `code` and the
 * message's reason come from the service's own error body, when the body is one.
 */
export class PrintingFailed extends Schema.TaggedError<PrintingFailed>()("PrintingFailed", {
  status: Schema.optional(Schema.Number),
  code: Schema.optional(Schema.String),
  message: Schema.String,
}) {}

/** Cloudflare answered 530: no cloudflared is connected for the print service, so the call never reached Fleet 1. */
export class PrintServiceOffline extends Schema.TaggedError<PrintServiceOffline>()("PrintServiceOffline", {
  message: Schema.String,
}) {}

/**
 * A print's outcome is unknown: the service may have taken the job. Thrown only then, so
 * Executor's "could not confirm its outcome" is true (TDD D10).
 */
export class PrintOutcomeUnknown extends Schema.TaggedError<PrintOutcomeUnknown>()("PrintOutcomeUnknown", {
  message: Schema.String,
}) {}

export type PrintError = PrintingFailed | PrintServiceOffline | PrintOutcomeUnknown;

/** Statuses after which a print may or may not have reached the service's queue. */
const outcomeUnknownStatuses = new Set([502, 504, 524]);

/** The Cloudflare Access headers of the account a call uses. */
export class PrintAccess extends Context.Service<PrintAccess, { readonly headers: Readonly<Record<string, string>> }>()(
  "@executor.sh/printing/PrintAccess",
) {}

export class PrintService extends Context.Service<
  PrintService,
  {
    /** The printer's state; `print service offline` when the service can't be reached at all. */
    readonly status: Effect.Effect<Status | Offline, PrintError>;
    readonly health: Effect.Effect<Health, PrintError>;
    /** Prints, or with `check` runs every check; refusals come back as answers, not errors. */
    readonly print: (input: PrintInput) => Effect.Effect<PrintAnswer, PrintError>;
    /** The service's jobs, newest first. */
    readonly listJobs: (input: { readonly limit?: number | undefined; readonly before?: number | undefined }) => Effect.Effect<JobList, PrintError>;
    readonly getJob: (id: number) => Effect.Effect<Schema.Json, PrintError>;
    /** Cancels a job; refusals come back as answers. */
    readonly cancelJob: (id: number) => Effect.Effect<CancelAnswer, PrintError>;
  }
>()("@executor.sh/printing/PrintService", {
  make: Effect.gen(function* () {
    const access = yield* PrintAccess;
    const client = yield* HttpClient.HttpClient;

    // The status decides; the body is read only when it is the service's own error, because
    // Cloudflare replaces 502, 504 and 530 bodies with its own page. Nothing is retried.
    const refused = (operation: string, response: HttpClientResponse.HttpClientResponse): Effect.Effect<never, PrintError> => {
      const { status } = response;
      if (status === 530) {
        return Effect.fail(new PrintServiceOffline({ message: "print service offline: Cloudflare can't reach the print service on Fleet 1" }));
      }
      return HttpClientResponse.schemaBodyJson(ErrorBody)(response).pipe(
        Effect.match({
          onFailure: () => new PrintingFailed({ status, message: `print service ${operation}: HTTP ${status}` }),
          onSuccess: ({ error }) => new PrintingFailed({ status, code: error.code, message: `print service ${operation}: ${error.code}: ${error.message}` }),
        }),
        Effect.flatMap(Effect.fail),
      );
    };

    const send = <S extends Schema.Top & { readonly DecodingServices: never }>(
      operation: string,
      request: HttpClientRequest.HttpClientRequest,
      schema: S,
    ): Effect.Effect<S["Type"], PrintError> =>
      client.execute(HttpClientRequest.setHeaders(request, access.headers)).pipe(
        Effect.mapError((cause) => new PrintingFailed({ message: `print service ${operation}: no answer (${cause.message})` })),
        Effect.flatMap((response): Effect.Effect<S["Type"], PrintError> =>
          response.status >= 200 && response.status < 300
            ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                Effect.mapError(() => new PrintingFailed({ status: response.status, message: `print service ${operation}: the answer isn't API v1` })),
              )
            : refused(operation, response),
        ),
      );

    const refusal = (code: string, message: string): PrintAnswer => ({ printed: false, refusal: { code, message } });

    const print = Effect.fn("print_service.print")(function* (input: PrintInput) {
      yield* Effect.annotateCurrentSpan({ check: input.check === true, base64Length: input.file.base64.length });

      // The PDF goes as the body unchanged: no JSON wrapping, no decoding, and a raw string body,
      // since bodyText would encode a second, byte copy of it. The Worker shares Executor's memory,
      // so each copy of a 27 MB string counts (TDD D11).
      const request = HttpClientRequest.post(`${base}/print`).pipe(
        HttpClientRequest.setUrlParams({
          name: input.file.name,
          requested_by: input.requestedBy,
          copies: input.copies === undefined ? undefined : String(input.copies),
          colour: input.colour,
          check: input.check === true ? "true" : undefined,
        }),
        HttpClientRequest.setBody(HttpBody.raw(input.file.base64, { contentType: "text/plain" })),
      );

      return yield* send("print", request, PrintAnswer).pipe(
        Effect.catchTag("PrintServiceOffline", (offline) => Effect.succeed(refusal("service_offline", offline.message))),
        Effect.catchTag("PrintingFailed", (failed): Effect.Effect<PrintAnswer, PrintingFailed | PrintOutcomeUnknown> => {
          if (failed.status === 429) {
            return Effect.succeed(refusal("rate_limited", failed.message));
          }

          if (input.check !== true && (failed.status === undefined || outcomeUnknownStatuses.has(failed.status))) {
            return Effect.fail(
              new PrintOutcomeUnknown({
                message: `${failed.message}. The print service may have taken the job; look for this requestedBy in printing.jobs.list before printing again`,
              }),
            );
          }

          return Effect.fail(failed);
        }),
      );
    });

    const listJobs = Effect.fn("print_service.list_jobs")(function* (input: { readonly limit?: number | undefined; readonly before?: number | undefined }) {
      const request = HttpClientRequest.get(`${base}/jobs`).pipe(
        HttpClientRequest.setUrlParams({
          limit: input.limit === undefined ? undefined : String(input.limit),
          before: input.before === undefined ? undefined : String(input.before),
        }),
      );

      return yield* send("jobs.list", request, JobList);
    });

    const getJob = Effect.fn("print_service.get_job")(function* (id: number) {
      return yield* send("jobs.get", HttpClientRequest.get(`${base}/jobs/${id}`), JobRecord);
    });

    const cancelJob = Effect.fn("print_service.cancel_job")(function* (id: number) {
      return yield* send("jobs.cancel", HttpClientRequest.post(`${base}/jobs/${id}/cancel`), CancelAnswer).pipe(
        Effect.catchTag("PrintServiceOffline", (offline) => Effect.succeed({ cancelled: false, refusal: { code: "service_offline", message: offline.message } })),
        Effect.catchTag("PrintingFailed", (failed): Effect.Effect<CancelAnswer, PrintingFailed | PrintOutcomeUnknown> => {
          if (failed.status === 429) {
            return Effect.succeed({ cancelled: false, refusal: { code: "rate_limited", message: failed.message } });
          }

          if (failed.status === undefined || outcomeUnknownStatuses.has(failed.status)) {
            return Effect.fail(new PrintOutcomeUnknown({ message: `${failed.message}. The cancel may have happened; check the job with printing.jobs.get` }));
          }

          return Effect.fail(failed);
        }),
      );
    });

    return {
      print,
      listJobs,
      getJob,
      cancelJob,
      status: send("status", HttpClientRequest.get(`${base}/status`), Status).pipe(
        Effect.catchTag("PrintServiceOffline", (): Effect.Effect<Offline> => Effect.succeed({ state: "print service offline" })),
        Effect.withSpan("print_service.status"),
      ),
      health: send("health", HttpClientRequest.get(`${base}/health`), Health).pipe(Effect.withSpan("print_service.health")),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

export type Account = { headers(): Record<string, string> };

/**
 * Runs one print service program with the account's Access headers and Executor's fetch. A 401, or
 * the service's 403 `caller_not_allowed`, is the service token's fault and becomes a ProviderError,
 * so Executor offers to reconnect; every other failure rejects as itself, with the service's message.
 */
export const runForAccount = <A>(account: Account, fetch: typeof globalThis.fetch, signal: AbortSignal, program: Effect.Effect<A, PrintError, PrintService>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.tapError((error) => Effect.logError("print service call failed", error)),
      Effect.catchTag("PrintingFailed", (failed): Effect.Effect<never, PrintingFailed | ProviderError> => {
        if (failed.status === 401) return Effect.fail(new ProviderError({ reason: "unauthorized", status: 401 }));
        if (failed.status === 403 && failed.code === "caller_not_allowed") return Effect.fail(new ProviderError({ reason: "forbidden", status: 403 }));
        return Effect.fail(failed);
      }),
      Effect.provide(
        PrintService.layer.pipe(
          Layer.provide(Layer.succeed(PrintAccess, PrintAccess.of({ headers: account.headers() }))),
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    ),
    { signal },
  );
