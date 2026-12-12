import {
  accountRouter,
  array,
  boolean,
  decodeJson,
  defineApp,
  mutation,
  object,
  query,
  router,
  string,
  userInterval,
  withApprovals,
  type Infer,
  type MutationContext,
  type QueryContext,
} from "apps";
import { liveOpenapiRouter } from "apps/openapi";
import { always } from "apps/operations/approval";
import { checkTimeZone, lastFiring, nextFiring, parseCron } from "./cron.js";
import { icons } from "./icon.js";
import { ampFetch, loadDocument, options, parameterDefaults } from "./openapi.js";
import { amp, ampWorkspace, API } from "./provider.js";

const requirements = { user: { accounts: { amp: amp.many(), workspace: ampWorkspace.many() } }, icons };
type Query = QueryContext<typeof requirements>;
type Mutation = MutationContext<typeof requirements>;
// An account holding a personal access token, the only credential that starts threads.
type TokenAccount = { id: string; headers(): Record<string, string> };

// The body of POST /api/v2/threads. Amp checks it when the run fires.
const ThreadRequest = object({
  message: string({ description: "First user message. The agent starts on it at once.", minLength: 1 }),
  project: string({ description: "Project ID or namespace/name, such as acme/web. Omit for a projectless orb." }).optional(),
  model: string({ description: "Model ID, model name or agent mode key, such as smart. Omit for the default." }).optional(),
  reasoningEffort: string({ description: "none, minimal, low, medium, high, xhigh or max." }).optional(),
  speed: string({ description: "standard, fast or plaid." }).optional(),
  visibility: string({ description: "private, group_shared, workspace_shared or public_unlisted." }).optional(),
  title: string({ description: "Thread title. Omit to let Amp name it." }).optional(),
  labels: array(string({ description: "Label: lowercase letters, digits and hyphens. At most 20 labels." })).optional(),
  orbProvider: string({ description: "builtin, or a self-hosted orb provider's name or ID." }).optional(),
  orbSize: string({ description: "Orb size, such as a1.medium." }).optional(),
  orbSandbox: string({ description: "Sandbox profile: isolated, internet, or a profile ID or name." }).optional(),
  spaceID: string({ description: "Space (T-...) to create the thread in." }).optional(),
});
type ThreadRequest = Infer<typeof ThreadRequest>;
// A message for a thread that already exists, sent with POST /api/v2/threads/{threadID}/messages.
const Target = object({
  threadID: string({ description: "Thread to message, T-...; the token's owner must be able to post to it." }),
  message: string({ description: "The user message. The agent answers it with the conversation so far.", minLength: 1 }),
});
type Target = Infer<typeof Target>;
// The scheduled_runs.thread column holds JSON of what a run sends: a ThreadRequest, or { target }.
type Payload = { target: Target } | ThreadRequest;
const Created = object({ thread: object({ id: string(), url: string() }) });

async function post(ctx: Mutation, account: TokenAccount, path: string, body: object, action: string) {
  const response = await ctx.fetch(`${API}${path}`, {
    method: "POST",
    signal: ctx.signal,
    headers: { ...account.headers(), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const reason = typeof error?.error === "string" ? error.error : "no reason given";
    throw new Error(`Amp refused to ${action} (HTTP ${response.status}): ${reason}`);
  }
  return (await decodeJson(response, Created)).thread;
}

// Amp's message ID is an idempotency key, so a run's message for one due time is posted at most once.
async function messageID(runID: string, at: number) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${runID}:${at}`)));
  return `M-${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 22)}`;
}

async function send(ctx: Mutation, account: TokenAccount, row: Row, at: number) {
  const payload = JSON.parse(row.thread) as Payload;
  if (!("target" in payload)) return post(ctx, account, "/threads", payload, "start the thread");
  const { threadID, message } = payload.target;
  return post(
    ctx, account, `/threads/${encodeURIComponent(threadID)}/messages`,
    { message, messageID: await messageID(row.id, at) }, `message thread ${threadID}`,
  );
}

// Scheduled runs live in the app's database, keyed by the token account that created them.
const Run = object({
  name: string(),
  cron: string(),
  timeZone: string(),
  enabled: boolean(),
  thread: ThreadRequest.optional(),
  target: Target.optional(),
  nextRunAt: string().optional(),
  lastFiredAt: string().optional(),
  lastThreadID: string().optional(),
  lastThreadURL: string().optional(),
  lastError: string().optional(),
});
const Fired = array(
  object({ name: string(), threadID: string().optional(), url: string().optional(), error: string().optional() }),
);
type Row = {
  id: string;
  name: string;
  cron: string;
  time_zone: string;
  thread: string;
  enabled: number;
  checked_at: number;
  last_fired_at: number | null;
  last_thread_id: string | null;
  last_thread_url: string | null;
  last_error: string | null;
};

// Tool results cannot hold undefined, so absent values are left out.
const present = (entries: Record<string, string | null>) =>
  Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== null)) as Record<string, string>;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const toRun = (row: Row) => {
  const payload = JSON.parse(row.thread) as Payload;
  return {
    name: row.name,
    cron: row.cron,
    timeZone: row.time_zone,
    enabled: row.enabled === 1,
    ...("target" in payload ? { target: payload.target } : { thread: payload }),
    ...present({
      nextRunAt: row.enabled === 1 ? iso(nextFiring(parseCron(row.cron), row.time_zone, Date.now())) : null,
      lastFiredAt: iso(row.last_fired_at),
      lastThreadID: row.last_thread_id,
      lastThreadURL: row.last_thread_url,
      lastError: row.last_error,
    }),
  };
};
const missing = (name: string) => new Error(`No scheduled run named "${name}".`);

async function fire(ctx: Mutation, account: TokenAccount, row: Row, at: number) {
  try {
    const thread = await send(ctx, account, row, at);
    ctx.sql.exec(
      "UPDATE scheduled_runs SET last_fired_at = ?, last_thread_id = ?, last_thread_url = ?, last_error = NULL WHERE id = ?",
      at, thread.id, thread.url, row.id,
    );
    return { name: row.name, threadID: thread.id, url: thread.url };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.sql.exec("UPDATE scheduled_runs SET last_fired_at = ?, last_error = ? WHERE id = ?", at, message, row.id);
    return { name: row.name, error: message };
  }
}

const Name = string({ description: "The run's name, such as weekly-report.", minLength: 1 });

const runTools = (account: TokenAccount) =>
  router({
    create: mutation(
      {
        description:
          'Schedule a thread on a five-field cron in an IANA time zone, such as cron "0 2 * * MON" with timeZone "Europe/Berlin" for every Monday at 02:00. Give `thread` to start a new thread each time, or `target` to send a message to a thread that already exists. It happens within a minute of its time once you enable the app\'s dispatch schedule. Times missed while paused do not catch up.',
        input: object({
          name: Name,
          cron: string({ description: "minute hour day-of-month month day-of-week; names such as MON and JAN work." }),
          timeZone: string({ description: "IANA time zone, such as Europe/Berlin. Defaults to UTC." }).default("UTC"),
          thread: ThreadRequest.optional(),
          target: Target.optional(),
        }),
        output: Run,
        approval: always(),
      },
      async (ctx: Mutation, { name, cron, timeZone, thread, target }) => {
        if ((thread === undefined) === (target === undefined)) throw new Error("Give exactly one of thread or target.");
        parseCron(cron);
        checkTimeZone(timeZone);
        const now = Date.now();
        const row = ctx.sql
          .exec<Row>(
            "INSERT INTO scheduled_runs (id, owner, name, cron, time_zone, thread, enabled, checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT (owner, name) DO NOTHING RETURNING *",
            crypto.randomUUID(), account.id, name, cron, timeZone, JSON.stringify(target ? { target } : thread), now, now,
          )
          .toArray()[0];
        if (!row) throw new Error(`A scheduled run named "${name}" already exists.`);
        return toRun(row);
      },
    ),
    list: query(
      { description: "List your scheduled runs with their next start and last result.", input: object({}), output: array(Run) },
      async (ctx: Query) =>
        ctx.sql.exec<Row>("SELECT * FROM scheduled_runs WHERE owner = ? ORDER BY name", account.id).toArray().map(toRun),
    ),
    setEnabled: mutation(
      {
        description: "Pause or resume a scheduled run. Resuming does not start times missed while paused.",
        input: object({ name: Name, enabled: boolean() }),
        output: Run,
      },
      async (ctx: Mutation, { name, enabled }) => {
        const row = ctx.sql
          .exec<Row>(
            "UPDATE scheduled_runs SET enabled = ?, checked_at = ? WHERE owner = ? AND name = ? RETURNING *",
            enabled ? 1 : 0, Date.now(), account.id, name,
          )
          .toArray()[0];
        if (!row) throw missing(name);
        return toRun(row);
      },
    ),
    runNow: mutation(
      {
        description: "Do a scheduled run now, starting its thread or sending its message, without changing its schedule.",
        input: object({ name: Name }),
        output: Fired,
        approval: always(),
      },
      async (ctx: Mutation, { name }) => {
        const row = ctx.sql
          .exec<Row>("SELECT * FROM scheduled_runs WHERE owner = ? AND name = ?", account.id, name)
          .toArray()[0];
        if (!row) throw missing(name);
        return [await fire(ctx, account, row, Date.now())];
      },
    ),
    remove: mutation(
      {
        description: "Delete a scheduled run.",
        input: object({ name: Name }),
        output: object({ removed: boolean() }),
        approval: always(),
      },
      async (ctx: Mutation, { name }) => ({
        removed: ctx.sql.exec("DELETE FROM scheduled_runs WHERE owner = ? AND name = ?", account.id, name).rowsWritten > 0,
      }),
    ),
  });

// The dispatch schedule calls this every minute, as each member who enables it.
const dispatch = mutation(
  {
    description:
      "Start the threads of your scheduled runs that came due since the last check. The app's dispatch schedule calls this every minute; calling it by hand is safe.",
    input: object({}),
    output: Fired,
  },
  async (ctx: Mutation) => {
    const now = Date.now();
    const fired = [];
    for (const account of ctx.user.accounts.amp) {
      const rows = ctx.sql
        .exec<Row>("SELECT * FROM scheduled_runs WHERE owner = ? AND enabled = 1", account.id)
        .toArray();
      for (const row of rows) {
        const due = lastFiring(parseCron(row.cron), row.time_zone, row.checked_at, now);
        // Claim the window before starting, so overlapping dispatches never start a run twice.
        const claimed =
          ctx.sql.exec("UPDATE scheduled_runs SET checked_at = ? WHERE id = ? AND checked_at = ?", now, row.id, row.checked_at)
            .rowsWritten > 0;
        if (claimed && due !== null) fired.push(await fire(ctx, account, row, due));
      }
    }
    return fired;
  },
);

export default defineApp(requirements, async ({ user, cache, fetch, signal }) => {
  const tokens = user?.accounts.amp ?? [];
  const accounts = [...tokens, ...(user?.accounts.workspace ?? [])];
  // Without the tagged document, the tools still work but report errors without Amp's reason.
  const document = accounts.length > 0 ? await loadDocument(cache).catch(() => undefined) : undefined;
  const source = document ? { document } : options.source;
  return {
    tools: router(
      {
        scheduledRuns: router(await accountRouter(tokens, runTools, { signal }), {
          title: "Scheduled runs",
          description: "Start Amp threads on a cron schedule in any time zone.",
        }),
        dispatchScheduledRuns: dispatch,
        api: router(
          await accountRouter(
            accounts,
            (account) =>
              withApprovals(
                liveOpenapiRouter({ ...options, source, parameterDefaults, fetch: ampFetch(fetch), cache, signal, account }),
                (tool) => (tool.kind === "mutation" ? always() : undefined),
              ),
            { signal },
          ),
          {
            title: "Amp API",
            description:
              "Every Amp External API operation the account's credential can call: threads, messages, workspace members, projects and repositories, groups, entitlements, model provider keys and analytics.",
          },
        ),
      },
      {
        title: "Amp",
        description:
          "Start Amp threads, send follow-ups, read threads, schedule recurring threads, and administer Amp workspaces.",
        instructions:
          "Two kinds of account: an Amp personal access token starts threads, posts messages and owns scheduled runs, as its owner and with their Amp credits; an Amp workspace application reads and manages the whole workspace but cannot start threads. " +
          "Start a thread with api.threads.v2ThreadsCreate ({ body: { message, project? } }), follow it with api.threads.v2ThreadsMetadataGet until agentState.state is idle (unset until the agent first reports), read replies with api.threads.v2ThreadsMessagesList, and send a follow-up with api.threads.v2ThreadsMessagesCreate. " +
          "Schedule a recurring thread with scheduledRuns.create; runs start only after the member enables the app's dispatch schedule (Schedules tab).",
        icons,
      },
    ),
    schedules: { dispatch: userInterval({ minutes: 1 }, dispatch, {}) },
  };
});
