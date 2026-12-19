// The wait tools over a fake Factory, with Effect's TestClock instead of real sleeps. Run with `bun test packages/factory`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { problem, withFakeFactory } from "./fake-factory.ts";
import { waitForTurn } from "./waits.ts";

const sessionId = "session-1";
const promptMessageId = "prompt-message";

const text = (value: string) => [{ type: "text", text: value }];
const userPrompt = { id: promptMessageId, role: "user", content: text("Say done") };
const page = (messages: readonly object[], nextCursor?: string) =>
  Response.json({ messages, pagination: { hasMore: nextCursor !== undefined, nextCursor: nextCursor ?? null } });

/** Runs waitForTurn under a TestClock, moving time forward by `advance` before collecting its result. */
const runWait = (answer: (request: Request) => Response, { advance = "0 seconds", timeoutSeconds }: { readonly advance?: Duration.Input; readonly timeoutSeconds?: number } = {}) => {
  const factory = withFakeFactory(answer);
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(waitForTurn({ sessionId, messageId: promptMessageId, timeoutSeconds }));
    yield* TestClock.adjust(advance);
    return yield* Fiber.join(fiber);
  });
  return { requests: factory.requests, result: Effect.runPromise(factory.provide(program).pipe(Effect.provide(TestClock.layer()))) };
};

const pathOf = (request: Request) => new URL(request.url).pathname;

test("given two 404s on a brand-new session, then idle with a reply, waitForTurn returns the reply", async () => {
  let sessionReads = 0;
  const { result } = runWait(
    (request) => {
      if (pathOf(request) === `/api/v0/sessions/${sessionId}`) return ++sessionReads <= 2 ? problem(404, "Session not found") : Response.json({ status: "idle" });
      return page([{ id: "reply-1", role: "assistant", content: text("done") }, userPrompt]);
    },
    { advance: "10 seconds" },
  );

  const turn = await result;

  assert.deepEqual(turn, { done: true, status: "idle", replies: [{ id: "reply-1", text: "done" }], pendingPrompts: [] });
});

test("given messages paged newest first, replies come back oldest first and stop at messageId", async () => {
  const newestPage = [
    { id: "reply-3", role: "assistant", content: text("third") },
    { id: "tool-result", role: "tool", content: text("ls output") },
    { id: "reply-2", role: "assistant", content: text("second") },
  ];
  const olderPage = [{ id: "reply-1", role: "assistant", content: text("first") }, userPrompt, { id: "earlier-turn", role: "assistant", content: text("from an earlier turn") }];
  const { requests, result } = runWait((request) => {
    if (pathOf(request) === `/api/v0/sessions/${sessionId}`) return Response.json({ status: "idle" });
    return new URL(request.url).searchParams.get("cursor") === "cursor-older" ? page(olderPage) : page(newestPage, "cursor-older");
  });

  const turn = await result;

  assert.deepEqual(
    turn.replies.map((reply) => reply.text),
    ["first", "second", "third"],
  );
  assert.equal(new URL(requests.at(-1)?.url ?? "").searchParams.get("limit"), "100");
});

test("given Droid waiting on a permission, waitForTurn returns at once with the prompt and done false", async () => {
  const permissionPrompt = { requestId: "permission-1", confirmationType: "exec", options: ["proceed_once", "cancel"] };
  const { result } = runWait((request) =>
    pathOf(request).endsWith("/elicitations") ? Response.json({ elicitations: [permissionPrompt] }) : Response.json({ status: "running" }),
  );

  const turn = await result;

  assert.deepEqual(turn, { done: false, status: "running", replies: [], pendingPrompts: [permissionPrompt] });
});

test("given a session still running at the 40-second default, waitForTurn returns done false after 14 polls", async () => {
  let sessionReads = 0;
  const { result } = runWait(
    (request) => {
      if (pathOf(request).endsWith("/elicitations")) return Response.json({ elicitations: [] });
      sessionReads++;
      return Response.json({ status: "running" });
    },
    { advance: "60 seconds" },
  );

  const turn = await result;

  // Polls at 0, 3, ..., 39 seconds; one more interval would pass 40.
  const pollsWithinFortySeconds = 14;
  assert.deepEqual([turn.done, turn.status, sessionReads], [false, "running", pollsWithinFortySeconds]);
});

test("given a timeout above 50 seconds, waitForTurn still returns before 50", async () => {
  let sessionReads = 0;
  const { result } = runWait(
    (request) => {
      if (pathOf(request).endsWith("/elicitations")) return Response.json({ elicitations: [] });
      sessionReads++;
      return Response.json({ status: "running" });
    },
    { advance: "120 seconds", timeoutSeconds: 300 },
  );

  await result;

  // Polls at 0, 3, ..., 48 seconds.
  const pollsWithinFiftySeconds = 17;
  assert.equal(sessionReads, pollsWithinFiftySeconds);
});

test("given a session that still answers 404 after 10 seconds, waitForTurn fails with Factory's 404", async () => {
  const { result } = runWait(() => problem(404, "Session not found"), { advance: "20 seconds" });

  await assert.rejects(result, (error: { _tag: string; status: number; message: string }) => {
    assert.deepEqual([error._tag, error.status, error.message], ["FactoryRefusal", 404, "Factory answered 404 http_404: Session not found"]);
    return true;
  });
});
