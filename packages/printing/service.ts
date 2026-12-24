// The print service's API v1 at printing.xapids.com, behind Cloudflare Access.
import { ProviderError } from "apps";
import { Context, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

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

export type PrintError = PrintingFailed | PrintServiceOffline;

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

    return {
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
