// Waits for long Factory work inside one call, returning within 50 seconds (TDD D7).
import { array, boolean, json, number, object, query, string } from "apps";
import { Clock, Effect, Option, Schema } from "effect";
import { type FactoryAccount, FactoryApi, type FactoryRefusal, runTool } from "./factory-api.js";

const pollInterval = "3 seconds";
const pollMillis = 3_000;
const defaultTimeoutSeconds = 40;
/** MCP clients such as Amp and Codex drop a call at about 60 seconds (research P4). */
const maxTimeoutSeconds = 50;

/** The deadline of a wait that started at `startedAt`, from the caller's timeout in seconds. */
const deadlineOf = (startedAt: number, timeoutSeconds: number | undefined) =>
  startedAt + Math.min(Math.max(timeoutSeconds ?? defaultTimeoutSeconds, 1), maxTimeoutSeconds) * 1_000;

/** True when one more poll interval would pass the deadline. */
const pastDeadline = (deadline: number) => Clock.currentTimeMillis.pipe(Effect.map((now) => now + pollMillis > deadline));

/**
 * Runs `check` every 3 seconds until `settled` says its state ends the wait or one more interval
 * would pass the deadline, and returns the last state.
 */
const poll = <S, E, R>(
  check: (startedAt: number) => Effect.Effect<S, E, R>,
  settled: (state: S) => boolean,
  timeoutSeconds: number | undefined,
) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const deadline = deadlineOf(startedAt, timeoutSeconds);
    while (true) {
      const state = yield* check(startedAt);
      if (settled(state) || (yield* pastDeadline(deadline))) return state;
      yield* Effect.sleep(pollInterval);
    }
  });

const timeoutInput = number({
  description: `Seconds to wait before returning done: false (default ${defaultTimeoutSeconds}, at most ${maxTimeoutSeconds}). Call again to keep waiting.`,
}).optional();

const Session = Schema.Struct({ status: Schema.optional(Schema.String) });

const Message = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  content: Schema.optional(Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }))),
});
type Message = typeof Message.Type;

const MessagePage = Schema.Struct({
  messages: Schema.Array(Message),
  pagination: Schema.optional(Schema.Struct({ hasMore: Schema.optional(Schema.Boolean), nextCursor: Schema.optional(Schema.NullOr(Schema.String)) })),
});

const Elicitations = Schema.Struct({ elicitations: Schema.Array(Schema.Json) });

/** A brand-new session answers 404 for up to about 5 seconds after executeDroidTurn (research P7). */
const notStoredGraceMillis = 10_000;
const messagePageSize = 100;
const maxMessagePages = 5;

export interface Reply {
  readonly id: string;
  readonly text: string;
}

export interface TurnState {
  readonly done: boolean;
  readonly status: string;
  readonly replies: readonly Reply[];
  readonly pendingPrompts: readonly Schema.Json[];
}

const sessionPath = (sessionId: string) => `/api/v0/sessions/${encodeURIComponent(sessionId)}`;

/** The session's status; `pending` while a new session's 404 is still inside its grace period. */
const sessionStatus = (sessionId: string, startedAt: number) =>
  FactoryApi.use((api) => api.get(sessionPath(sessionId), {}, Session)).pipe(
    Effect.map((session) => session.status ?? "pending"),
    Effect.catchTag("FactoryRefusal", (refusal: FactoryRefusal) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => (refusal.status === 404 && now - startedAt < notStoredGraceMillis ? Effect.succeed("pending") : Effect.fail(refusal))),
      ),
    ),
  );

const replyOf = (message: Message): Reply => ({
  id: message.id,
  text: (message.content ?? []).flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n"),
});

/**
 * Droid's text replies after `messageId`, oldest first. Factory pages messages newest first, the
 * opposite of its docs' example (research P7), so this reads pages until it meets `messageId`.
 */
const repliesAfter = Effect.fn("factory.repliesAfter")(function* (sessionId: string, messageId: string) {
  const api = yield* FactoryApi;
  const newerFirst: Message[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxMessagePages; page++) {
    const { messages, pagination } = yield* api.get(`${sessionPath(sessionId)}/messages`, { limit: messagePageSize, cursor }, MessagePage);
    const at = messages.findIndex((message) => message.id === messageId);
    newerFirst.push(...(at === -1 ? messages : messages.slice(0, at)));
    cursor = pagination?.nextCursor ?? undefined;
    if (at !== -1 || pagination?.hasMore !== true || cursor === undefined) break;
  }
  return newerFirst
    .filter((message) => message.role === "assistant")
    .map(replyOf)
    .filter((reply) => reply.text !== "")
    .reverse();
});

/** One look at the turn: done once the session is idle with a reply after `messageId`. */
const turnState = (sessionId: string, messageId: string, startedAt: number) =>
  Effect.gen(function* () {
    const api = yield* FactoryApi;
    const status = yield* sessionStatus(sessionId, startedAt);
    if (status === "idle") {
      const replies = yield* repliesAfter(sessionId, messageId);
      return { done: replies.length > 0, status, replies, pendingPrompts: [] } satisfies TurnState;
    }
    if (status === "pending") return { done: false, status, replies: [], pendingPrompts: [] } satisfies TurnState;
    const { elicitations } = yield* api.get(`${sessionPath(sessionId)}/elicitations`, {}, Elicitations);
    return { done: false, status, replies: [], pendingPrompts: elicitations } satisfies TurnState;
  });

/** Waits until the session is idle with a reply after `messageId`, Droid asks something, or time runs out. */
export const waitForTurn = Effect.fn("factory.waitForTurn")(function* (input: {
  readonly sessionId: string;
  readonly messageId: string;
  readonly timeoutSeconds?: number | undefined;
}) {
  return yield* poll(
    (startedAt) => turnState(input.sessionId, input.messageId, startedAt),
    (state) => state.done || state.pendingPrompts.length > 0,
    input.timeoutSeconds,
  );
});

const TurnOutput = object({
  done: boolean({ description: "True when the session is idle and Droid replied after messageId." }),
  status: string({ description: "The session's status: pending, running or idle." }),
  replies: array(object({ id: string(), text: string({ description: "Droid's text reply; replies after messageId come oldest first." }) })),
  pendingPrompts: array(json()),
});

export const waitForTurnTool = (account: FactoryAccount) =>
  query(
    {
      description:
        "Wait for a Droid turn started with api.droid.executeDroidTurn or api.sessions.postMessage, and return Droid's replies. " +
        `Returns within ${maxTimeoutSeconds} seconds: done: false means call again. pendingPrompts lists permission requests and questions Droid is waiting on; ` +
        "answer each with api.sessions.answerSessionElicitation, then wait again.",
      input: object({
        sessionId: string({ minLength: 1, description: "The sessionId executeDroidTurn returned." }),
        messageId: string({ minLength: 1, description: "The messageId executeDroidTurn returned: replies after this message count." }),
        timeoutSeconds: timeoutInput,
      }),
      output: TurnOutput,
    },
    (ctx, input) => runTool(ctx, account, waitForTurn(input)),
  );

const Run = Schema.Struct({
  sessionId: Schema.String,
  status: Schema.String,
  outcome: Schema.optional(Schema.String),
  completedAt: Schema.optional(Schema.Number),
});
const decodeRun = Schema.decodeUnknownOption(Run);

const RunPage = Schema.Struct({
  runs: Schema.Array(Schema.Json),
  pagination: Schema.Struct({ hasMore: Schema.Boolean, nextCursor: Schema.NullOr(Schema.String) }),
});

const runPageSize = 100;
const maxRunPages = 5;

export interface RunState {
  readonly done: boolean;
  readonly run: Schema.Json | null;
}

/**
 * The run that started `sessionId`, as Factory lists it. Run lists carry no run id, so the run is
 * found by the session runAutomation returned (research P8).
 */
const runBySession = Effect.fn("factory.runBySession")(function* (automationId: string, sessionId: string) {
  const api = yield* FactoryApi;
  let cursor: string | undefined;
  for (let page = 0; page < maxRunPages; page++) {
    const { runs, pagination } = yield* api.get(`/api/v0/automations/${encodeURIComponent(automationId)}/runs`, { limit: runPageSize, cursor }, RunPage);
    for (const run of runs) {
      const state = Option.getOrUndefined(decodeRun(run));
      if (state?.sessionId === sessionId) return { done: state.outcome !== undefined || (state.status === "idle" && state.completedAt !== undefined), run } satisfies RunState;
    }
    cursor = pagination.nextCursor ?? undefined;
    if (!pagination.hasMore || cursor === undefined) break;
  }
  return { done: false, run: null } satisfies RunState;
});

/** Waits until the automation run that started `sessionId` has an outcome or has finished. */
export const waitForRun = Effect.fn("factory.waitForRun")(function* (input: {
  readonly automationId: string;
  readonly sessionId: string;
  readonly timeoutSeconds?: number | undefined;
}) {
  return yield* poll(() => runBySession(input.automationId, input.sessionId), (state) => state.done, input.timeoutSeconds);
});

const Environment = Schema.Struct({
  latestBuild: Schema.optional(Schema.Struct({ id: Schema.String, status: Schema.String, supersededBy: Schema.optional(Schema.String) })),
});

/** Statuses a build ends in. A cancelled and retried build ends `superseded` (research P8). */
const finishedBuildStatuses = new Set(["succeeded", "failed", "superseded"]);

/** Absent fields are left out rather than set to undefined, which a tool's output can't carry. */
export interface BuildState {
  readonly done: boolean;
  readonly status: string;
  readonly buildId?: string;
  readonly supersededBy?: string;
}

const buildState = (environmentId: string) =>
  FactoryApi.use((api) => api.get(`/api/v0/environments/${encodeURIComponent(environmentId)}`, {}, Environment)).pipe(
    Effect.map(({ latestBuild }): BuildState => {
      if (latestBuild === undefined) return { done: false, status: "none" };
      const build = { done: finishedBuildStatuses.has(latestBuild.status), status: latestBuild.status, buildId: latestBuild.id };
      return latestBuild.supersededBy === undefined ? build : { ...build, supersededBy: latestBuild.supersededBy };
    }),
  );

/** Waits until the environment's latest build succeeds, fails or is superseded. */
export const waitForBuild = Effect.fn("factory.waitForBuild")(function* (input: { readonly environmentId: string; readonly timeoutSeconds?: number | undefined }) {
  return yield* poll(() => buildState(input.environmentId), (state) => state.done, input.timeoutSeconds);
});

const Computer = Schema.Struct({ status: Schema.optional(Schema.String), providerStatus: Schema.optional(Schema.NullOr(Schema.String)) });

export interface ComputerState {
  readonly done: boolean;
  readonly status: string;
  readonly providerStatus?: string;
}

const computerState = (computerId: string) =>
  FactoryApi.use((api) => api.get(`/api/v0/computers/${encodeURIComponent(computerId)}`, {}, Computer)).pipe(
    Effect.map(({ status = "provisioning", providerStatus }): ComputerState => {
      const state = { done: status === "active" || status === "error", status };
      return providerStatus === undefined || providerStatus === null ? state : { ...state, providerStatus };
    }),
  );

/** Waits until the computer is active or in error. */
export const waitUntilReady = Effect.fn("factory.waitUntilReady")(function* (input: { readonly computerId: string; readonly timeoutSeconds?: number | undefined }) {
  return yield* poll(() => computerState(input.computerId), (state) => state.done, input.timeoutSeconds);
});

const returnsWithin = `Returns within ${maxTimeoutSeconds} seconds; done: false means call again.`;

export const waitForRunTool = (account: FactoryAccount) =>
  query(
    {
      description: `Wait for an automation run started with api.automations.runAutomation to finish, following it by the sessionId runAutomation returned. ${returnsWithin}`,
      input: object({
        automationId: string({ minLength: 1 }),
        sessionId: string({ minLength: 1, description: "The sessionId api.automations.runAutomation returned." }),
        timeoutSeconds: timeoutInput,
      }),
      output: object({
        done: boolean({ description: "True when the run has an outcome, or is idle with completedAt." }),
        run: json(),
      }),
    },
    (ctx, input) => runTool(ctx, account, waitForRun(input)),
  );

export const waitForBuildTool = (account: FactoryAccount) =>
  query(
    {
      description: `Wait for an environment's latest build to succeed, fail or be superseded by a newer build. ${returnsWithin}`,
      input: object({ environmentId: string({ minLength: 1 }), timeoutSeconds: timeoutInput }),
      output: object({
        done: boolean(),
        status: string({ description: "queued, building, validating, succeeded, failed or superseded; none before the first build." }),
        buildId: string().optional(),
        supersededBy: string({ description: "The build that replaced this one, when Factory names it." }).optional(),
      }),
    },
    (ctx, input) => runTool(ctx, account, waitForBuild(input)),
  );

export const waitUntilReadyTool = (account: FactoryAccount) =>
  query(
    {
      description: `Wait for a computer to become active, or to fail. ${returnsWithin}`,
      input: object({ computerId: string({ minLength: 1 }), timeoutSeconds: timeoutInput }),
      output: object({
        done: boolean(),
        status: string({ description: "provisioning, active or error." }),
        providerStatus: string().optional(),
      }),
    },
    (ctx, input) => runTool(ctx, account, waitUntilReady(input)),
  );
