import {
  boolean,
  defineApp,
  defineProvider,
  dynamicSkills,
  header,
  json,
  jsonSchema,
  mutation,
  number,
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
import { always } from "apps/operations/approval";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { FetchHttpClient } from "effect/http";
import { commands, globalFlags, gogBuild, gogVersion, type GogCommand } from "./commands.js";
import { GatewayAccess, type GatewayError, gatewayHost, type GatewayRefused, GogGateway } from "./gateway.js";
import { icons } from "./icon.js";
import { argv, description, plan, servers, toolPath } from "./invocation.js";
import { envelope, jobSnapshot } from "./result.js";
import { appSkills, github, type Upstream } from "./upstream-skill.js";

type Account = { headers(): Record<string, string> };

/**
 * Runs one gateway program with the account's Access headers and Executor's fetch. A 401, or the
 * gateway's 403 `caller_not_allowed`, is the service token's fault and becomes a ProviderError, so
 * Executor offers to reconnect; every other refusal rejects as itself.
 */
const runForAccount = <A>(
  account: Account,
  fetch: typeof globalThis.fetch,
  signal: AbortSignal,
  program: Effect.Effect<A, GatewayError, GogGateway>,
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.tapError((error) => Effect.logError("gog gateway call failed", error)),
      Effect.catchTag("GatewayRefused", (refusal): Effect.Effect<never, GatewayRefused | ProviderError> => {
        if (refusal.status === 401) return Effect.fail(new ProviderError({ reason: "unauthorized", status: 401 }));
        if (refusal.status === 403 && refusal.code === "caller_not_allowed") return Effect.fail(new ProviderError({ reason: "forbidden", status: 403 }));
        return Effect.fail(refusal);
      }),
      Effect.provide(
        GogGateway.layer.pipe(
          Layer.provide(Layer.succeed(GatewayAccess, GatewayAccess.of({ headers: account.headers() }))),
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    ),
    { signal },
  );

const gateway = defineProvider({
  name: "gogcli gateway",
  hosts: [gatewayHost],
  auth: {
    serviceToken: secrets({
      label: "Service token",
      guide: `
        A Cloudflare Access service token that the gog gateway at ${gatewayHost} admits. Copy its
        client ID and client secret from the 1Password item
        CLOUDFLARE_XAPIDS_EXECUTOR_GOGCLI_ACCESS_GOG_GATEWAY_PRODUCTION_SERVICE_TOKEN.
      `,
      fields: object({
        clientId: string({ minLength: 1, title: "Client ID", description: "The token's CF-Access-Client-Id value, ending in `.access`." }),
        clientSecret: string({ minLength: 1, title: "Client secret", description: "The token's CF-Access-Client-Secret value." }),
      }),
      request: ({ clientId, clientSecret }) => [header("cf-access-client-id", clientId), header("cf-access-client-secret", clientSecret)],
    }),
  },
  async health({ account, fetch, signal }) {
    await runForAccount(account, fetch, signal, GogGateway.use((gog) => gog.health));
  },
});

const requirements = { app: { accounts: { github } }, user: { accounts: { gateway } }, icons };
type Context = QueryContext<typeof requirements>;
type WriteContext = MutationContext<typeof requirements>;

const callGog = Effect.fn("gogcli.call")(function* (command: GogCommand, input: Schema.Json) {
  // The host has already checked the input against the tool's object schema.
  if (!Predicate.isObject(input)) return yield* Effect.die(new Error(`${command.path}: input is not an object`));
  const stdin = Predicate.isString(input.stdin) ? Base64.encode(input.stdin) : undefined;
  const stdinBase64 = Predicate.isString(input.stdinBase64) ? input.stdinBase64 : stdin;
  const files = Array.isArray(input.files)
    ? input.files.flatMap((file) =>
        Predicate.isObject(file) && Predicate.isString(file.name) && Predicate.isString(file.contentBase64) ? [{ name: file.name, content_b64: file.contentBase64 }] : [],
      )
    : undefined;
  const gog = yield* GogGateway;
  const run = {
    args: argv(command, input),
    ...(Predicate.isUndefined(files) ? {} : { files }),
    ...(Predicate.isUndefined(stdinBase64) ? {} : { stdin_b64: stdinBase64 }),
  };
  if (servers.has(command.path) || input.background === true) {
    const started = yield* gog.startJob({ ...run, keep_stdin_open: input.keepStdinOpen === true });
    return { jobId: started.job_id, startedAt: started.started_at };
  }
  const answer = yield* gog.run({ ...run, ...(Predicate.isNumber(input.timeoutSeconds) ? { timeout_s: input.timeoutSeconds } : {}) });
  return envelope(answer);
});

/** A read is a query; a write is a mutation that runs only once Executor approves it. */
const tool = (command: GogCommand) => {
  const input = jsonSchema(plan(command).inputSchema);
  const run = (ctx: Context | WriteContext, input: Schema.Json) =>
    runForAccount(ctx.user.accounts.gateway, ctx.fetch, ctx.signal, callGog(command, input));
  return command.read
    ? query({ description: description(command), input, output: json() }, (ctx: Context, input) => run(ctx, input))
    : mutation({ description: description(command), input, output: json(), approval: always() }, (ctx: WriteContext, input) =>
        run(ctx, input),
      );
};

const health = query(
  {
    description: `The gateway's health answer, with the gog release this app was built from (\`app\`) and whether the gateway runs the same version (\`sameGogVersion\`).`,
    input: object({}),
    output: json(),
  },
  (ctx: Context) =>
    runForAccount(
      ctx.user.accounts.gateway,
      ctx.fetch,
      ctx.signal,
      GogGateway.use((gog) => gog.health).pipe(
        Effect.map((answer) => ({ ...answer, app: { gogVersion, gogBuild }, sameGogVersion: answer.gog_version === gogVersion })),
      ),
    ),
);

// The job tools (TDD D1, D9). Each says to keep the job ID, since the gateway can't list jobs.
const keepJobId =
  "Return the job ID from the code execution before doing anything else with it: the gateway can't list jobs, so a lost ID can't be found again.";
const jobId = string({ minLength: 1, description: `The \`jobId\` a tool started with \`background: true\`, or a server command, returned. ${keepJobId}` });
const forAccount = <A>(ctx: Context | WriteContext, program: Effect.Effect<A, GatewayError, GogGateway>) =>
  runForAccount(ctx.user.accounts.gateway, ctx.fetch, ctx.signal, program);

const jobs = router({
  read: query(
    {
      description: `A background job's state and its output from byte offsets: \`{ jobId, running, exitCode, startedAt, endedAt, stdout, stdoutBytes, stdoutSize, stdoutTruncated, stderr, stderrBytes, stderrSize, stderrTruncated }\`, with \`files\` and \`filesTruncated\` once the job has ended. Output is text, at most 4 MiB per stream per read; read again from \`stdoutOffset + stdoutBytes\`. The gateway keeps up to 16 MiB of each stream, and an ended job for an hour. ${keepJobId}`,
      input: object({
        jobId,
        stdoutOffset: number({ description: "The byte of stdout to read from." }).default(0),
        stderrOffset: number({ description: "The byte of stderr to read from." }).default(0),
      }),
      output: json(),
    },
    (ctx: Context, input) =>
      forAccount(ctx, GogGateway.use((gog) => gog.readJob(input)).pipe(Effect.map(jobSnapshot))),
  ),
  stdin: mutation(
    {
      description: `Write to a running background job's stdin, which stays open only when the job started with \`keepStdinOpen: true\`, and close it with \`close: true\`. Drive \`mcp\` this way, one JSON-RPC message per line. Answers \`{ ok: true }\`; the gateway answers 409 once the job has ended. ${keepJobId}`,
      input: object({
        jobId,
        data: string({ description: "Text to write, such as one JSON-RPC message ending in a newline. If dataBase64 is also given, dataBase64 is used." }).optional(),
        dataBase64: string({ description: "Bytes to write, base64-encoded." }).optional(),
        close: boolean({ description: "Close stdin after writing." }).default(false),
      }),
      output: json(),
      approval: always(),
    },
    (ctx: WriteContext, input) => {
      const dataB64 = Option.orElse(Option.fromNullishOr(input.dataBase64), () => Option.map(Option.fromNullishOr(input.data), Base64.encode));
      return forAccount(ctx, GogGateway.use((gog) => gog.writeJobStdin({ jobId: input.jobId, dataB64, close: input.close })));
    },
  ),
  stop: mutation(
    {
      description: `Stop a background job with SIGTERM, or SIGKILL with \`kill: true\`, and answer its last state as \`gateway.jobs.read\` does. With \`remove: true\` the gateway also deletes the job and its output at once, killing it if it still runs; reading it then fails with status 404. Stop and remove every job you start. ${keepJobId}`,
      input: object({
        jobId,
        kill: boolean({ description: "Send SIGKILL instead of SIGTERM." }).default(false),
        remove: boolean({ description: "Also delete the job and its output." }).default(false),
      }),
      output: json(),
      approval: always(),
    },
    (ctx: WriteContext, input) =>
      forAccount(ctx, GogGateway.use((gog) => gog.stopJob(input)).pipe(Effect.map(jobSnapshot))),
  ),
});

type Entry = { readonly path: readonly string[]; readonly command: GogCommand };

// gog's command paths as nested routers: `gmail.thread.get` is tools.gogcli.gmail.thread.get.
const routes = (entries: readonly Entry[]): Record<string, RouterChild<Context, WriteContext>> =>
  Object.fromEntries(
    [...new Set(entries.map(({ path }) => path[0]))].map((key) => {
      const under = entries.filter(({ path }) => path[0] === key);
      const leaf = under.find(({ path }) => path.length === 1);
      return [key, leaf ? tool(leaf.command) : router(routes(under.map(({ path, command }) => ({ path: path.slice(1), command }))))];
    }),
  );
const entries = commands.map((command) => ({ path: toolPath(command), command }));

// The router's instructions publish as the generated `tools` skill. The rules live in the app's own
// skill, so this only points there and lists gog's global flags, which come from commands.ts.
const instructions = `
Before a first call, read this app's skill \`gogcli\`: how each tool runs a gog command, which Google account to pass, how writes, files and long runs work, and gog's own guidance.

gog's global flags, on every tool:
${globalFlags.map((flag) => `- \`${flag.name}\`: ${flag.help}`).join("\n")}
`;

// gog's own skill, from openclaw/gogcli. The cuts are what only applies to a local gog: keyring
// and OAuth setup, which fleet-2's admins do, and gog's repository.
const gog: Upstream = {
  name: "gog",
  heading: "gog's own guidance",
  intro:
    "What follows is gog's own skill, from openclaw/gogcli, without its local setup. Its examples are gog command lines: run each as the matching tool, with `--account` as `account`, every other flag as an input in camelCase (`--wrap-untrusted` is `wrapUntrusted: true`), and a local file such as `--file data.md` passed in `files`. Where it and the sections above differ, the sections above hold.",
  cuts: {
    sections: ["Auth"],
    blocks: ["If `GOG_KEYRING_PASSWORD`", "In headless/service agents", "For shared agent environments"],
    rest: ["Docs:"],
  },
};

const tools = router(
  { ...routes(entries), gateway: router({ health, jobs }) },
  {
    title: "gogcli",
    description: "gog, the Google Workspace CLI, through the gog gateway: Gmail, Calendar, Drive, Docs, Sheets and more, with gog's own commands, flags and output.",
    icons,
    instructions,
  },
);

export default defineApp(requirements, async (ctx) => ({
  tools,
  skills: [],
  dynamicSkills: dynamicSkills({ list: () => appSkills(ctx, ctx.app.accounts.github, "gogcli", gog) }),
}));
