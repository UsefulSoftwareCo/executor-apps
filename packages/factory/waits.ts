// Waits for long Factory work inside one call, returning within 50 seconds (TDD D7).
import { array, boolean, json, number, object, query, string } from "apps";
import { Clock, Effect, Schema } from "effect";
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

/** Waits until the session is idle with a reply after `messageId`, Droid asks something, or time runs out. */
export const waitForTurn = Effect.fn("factory.waitForTurn")(function* (input: { readonly sessionId: string; readonly messageId: string; readonly timeoutSeconds?: number | undefined }) {
  const api = yield* FactoryApi;
  const startedAt = yield* Clock.currentTimeMillis;
  const deadline = deadlineOf(startedAt, input.timeoutSeconds);
  while (true) {
    const status = yield* sessionStatus(input.sessionId, startedAt);
    if (status === "idle") {
      const replies = yield* repliesAfter(input.sessionId, input.messageId);
      if (replies.length > 0) return { done: true, status, replies, pendingPrompts: [] } satisfies TurnState;
    } else if (status !== "pending") {
      const { elicitations } = yield* api.get(`${sessionPath(input.sessionId)}/elicitations`, {}, Elicitations);
      if (elicitations.length > 0) return { done: false, status, replies: [], pendingPrompts: elicitations } satisfies TurnState;
    }
    if (yield* pastDeadline(deadline)) return { done: false, status, replies: [], pendingPrompts: [] } satisfies TurnState;
    yield* Effect.sleep(pollInterval);
  }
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
