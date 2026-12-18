import {
  defineApp,
  defineProvider,
  header,
  json,
  mutation,
  type MutationContext,
  object,
  ProviderError,
  query,
  type QueryContext,
  router,
  type RouterChild,
  secrets,
  string,
} from "apps";
import { Effect, Layer, Predicate } from "effect";
import { FetchHttpClient } from "effect/http";
import { commands, wacliVersion } from "./commands.js";
import { GatewayAccess, type GatewayError, gatewayHost, WacliGateway } from "./gateway.js";
import { icons } from "./icon.js";
import { argv, type Field, fields, inputSchema } from "./invocation.js";

type Account = { headers(): Record<string, string> };

// Stands in for the body Cloudflare drops on a 504 or 524.
const timeoutHint = "the command may have run or may still be running; use a background job for long runs";

/**
 * Runs one gateway program with the account's Access headers and the call's own fetch and signal.
 * Only GatewayRefused leaves as itself. Access refusals, timeouts and lost answers become
 * ProviderError, so Executor words them as service failures (TDD D5).
 */
const runCall = <A>(
  account: Account,
  fetch: typeof globalThis.fetch,
  signal: AbortSignal,
  program: Effect.Effect<A, GatewayError, WacliGateway>,
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.tapError((error) => Effect.logWarning("wacli gateway call failed", error)),
      Effect.catchTags({
        GatewayAccessDenied: ({ status }) => Effect.fail(new ProviderError({ reason: status === 401 ? "unauthorized" : "forbidden", status })),
        GatewayTimeout: ({ status }) => Effect.fail(new ProviderError({ reason: "unavailable", status, upstream: { code: "timeout", message: timeoutHint } })),
        GatewayUnreachable: ({ status, cause }) =>
          Effect.fail(
            new ProviderError({
              reason: "unavailable",
              status,
              ...(Predicate.isError(cause) ? { upstream: { code: "unreachable", message: cause.message } } : {}),
            }),
          ),
      }),
      Effect.provide(
        WacliGateway.layer.pipe(
          Layer.provide(Layer.succeed(GatewayAccess, GatewayAccess.of({ headers: account.headers() }))),
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
      // Executor swaps the sealed secrets in only on requests through the call's own fetch.
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    ),
    { signal },
  );

const gateway = defineProvider({
  name: "wacli gateway",
  hosts: [gatewayHost],
  auth: {
    serviceToken: secrets({
      label: "Service token",
      guide: `
        A Cloudflare Access service token that the wacli gateway at ${gatewayHost} admits. Copy its
        client ID and client secret from the 1Password vault Executor, item
        CLOUDFLARE_XAPIDS_EXECUTOR_ACCESS_GOG_WACLI_GATEWAY_PRODUCTION_SERVICE_TOKEN.
      `,
      fields: object({
        clientId: string({ minLength: 1, title: "Client ID", description: "The token's CF-Access-Client-Id value, ending in `.access`." }),
        clientSecret: string({ minLength: 1, title: "Client secret", description: "The token's CF-Access-Client-Secret value." }),
      }),
      request: ({ clientId, clientSecret }) => [header("CF-Access-Client-Id", clientId), header("CF-Access-Client-Secret", clientSecret)],
    }),
  },
  async health({ account, fetch, signal }) {
    await runCall(account, fetch, signal, WacliGateway.use((wacli) => wacli.health));
    return { accountInfo: { displayName: gatewayHost } };
  },
});

const requirements = { app: { accounts: { gateway } }, icons };
type Query = QueryContext<typeof requirements>;
type Mutation = MutationContext<typeof requirements>;
type Context = Query | Mutation;

const callCommand = Effect.fn("wacli.call")(function* (path: string, own: readonly Field[], input: Readonly<Record<string, unknown>>) {
  const { files, stdin_b64, timeout_s } = input;
  return yield* (yield* WacliGateway).run({
    args: argv(path, own, input),
    ...(Array.isArray(files) ? { files } : {}),
    ...(Predicate.isString(stdin_b64) ? { stdin_b64 } : {}),
    ...(Predicate.isNumber(timeout_s) ? { timeout_s } : {}),
  });
});

const tool = ([path, kind, help]: (typeof commands)[number]) => {
  const own = fields(help);
  const options = { description: help, input: inputSchema(own), output: json() };
  const run = (ctx: Context, input: Readonly<Record<string, unknown>>) =>
    runCall(ctx.app.accounts.gateway, ctx.fetch, ctx.signal, callCommand(path, own, input));
  return kind === "q" ? query(options, run) : mutation(options, run);
};

type Entry = { readonly path: readonly string[]; readonly command: (typeof commands)[number] };

// wacli's command paths as nested routers. `auth` and `sync` run themselves and also have
// subcommands, so they mount under a key of their own name: tools.wacli.auth.auth.
const routes = (entries: readonly Entry[]): Record<string, RouterChild<Query, Mutation>> =>
  Object.fromEntries(
    [...new Set(entries.map(({ path }) => path[0] ?? ""))].map((key) => {
      const under = entries.filter(({ path }) => path[0] === key);
      const self = under.find(({ path }) => path.length === 1);
      const children = under.filter(({ path }) => path.length > 1).map(({ path, command }) => ({ path: path.slice(1), command }));
      if (children.length === 0 && self !== undefined) return [key, tool(self.command)];
      return [key, router({ ...(self === undefined ? {} : { [key]: tool(self.command) }), ...routes(children) })];
    }),
  );

const health = query(
  {
    description: "The gateway's health answer, with the wacli release this app was generated from beside it (`app.wacli_version`).",
    input: object({}),
    output: json(),
  },
  (ctx: Context) =>
    runCall(
      ctx.app.accounts.gateway,
      ctx.fetch,
      ctx.signal,
      WacliGateway.use((wacli) => wacli.health).pipe(Effect.map((answer) => ({ ...answer, app: { wacli_version: wacliVersion } }))),
    ),
);

export default defineApp(requirements, {
  tools: router(
    { ...routes(commands.map((command) => ({ path: command[0].split("."), command }))), gateway: router({ health }) },
    {
      title: "wacli",
      description: "wacli, the WhatsApp CLI, through the wacli gateway: every wacli command with its own flags and output.",
      icons,
    },
  ),
});
