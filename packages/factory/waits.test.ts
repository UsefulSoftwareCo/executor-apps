// The wait tools over a fake Factory, with Effect's TestClock instead of real sleeps. Run with `bun test packages/factory`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { hostFactory, problem, withFakeFactory } from "./fake-factory.ts";
import type { FactoryApi } from "./factory-api.ts";
import { waitForBuild, waitForRun, waitForTurn, waitUntilReady } from "./waits.ts";

const sessionId = "session-1";
const promptMessageId = "prompt-message";

const text = (value: string) => [{ type: "text", text: value }];
const userPrompt = { id: promptMessageId, role: "user", content: text("Say done") };
const page = (messages: readonly object[], nextCursor?: string) =>
  Response.json({ messages, pagination: { hasMore: nextCursor !== undefined, nextCursor: nextCursor ?? null } });

/** Runs `wait` under a TestClock against a fake Factory, moving time forward by `advance` first. */
const runUnderTestClock = <A, E>(wait: Effect.Effect<A, E, FactoryApi>, answer: (request: Request) => Response, advance: Duration.Input) => {
  const factory = withFakeFactory(answer);
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(wait);
    yield* TestClock.adjust(advance);
    return yield* Fiber.join(fiber);
  });
  return { requests: factory.requests, result: Effect.runPromise(factory.provide(program).pipe(Effect.provide(TestClock.layer()))) };
};

/** Runs waitForTurn under a TestClock, moving time forward by `advance` before collecting its result. */
const runWait = (answer: (request: Request) => Response, { advance = "0 seconds", timeoutSeconds }: { readonly advance?: Duration.Input; readonly timeoutSeconds?: number } = {}) => {
  return runUnderTestClock(waitForTurn({ sessionId, messageId: promptMessageId, timeoutSeconds }), answer, advance);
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

test("given the run for a session on the second page, waitForRun returns it once it has an outcome", async () => {
  const automationId = "automation-1";
  const runSessionId = "run-session";
  const otherRun = { sessionId: "other-session", status: "idle", startedAt: 1, completedAt: 2 };
  let firstPageReads = 0;
  const { result } = runUnderTestClock(
    waitForRun({ automationId, sessionId: runSessionId }),
    (request) => {
      if (new URL(request.url).searchParams.get("cursor") !== "older-runs") {
        firstPageReads++;
        return Response.json({ runs: [otherRun], pagination: { hasMore: true, nextCursor: "older-runs" } });
      }
      const outcome = firstPageReads >= 2 ? { outcome: "success" } : {};
      return Response.json({ runs: [{ sessionId: runSessionId, status: "running", startedAt: 3, ...outcome }], pagination: { hasMore: false, nextCursor: null } });
    },
    "10 seconds",
  );

  const state = await result;

  assert.deepEqual(state, { done: true, run: { sessionId: runSessionId, status: "running", startedAt: 3, outcome: "success" } });
});

test("given a build that was cancelled and retried, waitForBuild counts superseded as finished and names the newer build", async () => {
  const { result } = runUnderTestClock(
    waitForBuild({ environmentId: "environment-1" }),
    () => Response.json({ latestBuild: { id: "build-1", status: "superseded", supersededBy: "build-2" } }),
    "0 seconds",
  );

  assert.deepEqual(await result, { done: true, status: "superseded", buildId: "build-1", supersededBy: "build-2" });
});

test("given a computer provisioning, then active, waitUntilReady returns once it is active", async () => {
  let reads = 0;
  const { result } = runUnderTestClock(
    waitUntilReady({ computerId: "computer-1" }),
    () => Response.json(++reads < 3 ? { status: "provisioning", providerStatus: "provisioning" } : { status: "active", providerStatus: "running" }),
    "10 seconds",
  );

  assert.deepEqual(await result, { done: true, status: "active", providerStatus: "running" });
});

test("given a build still building at a 10-second timeout, waitForBuild returns done false", async () => {
  const { result } = runUnderTestClock(
    waitForBuild({ environmentId: "environment-1", timeoutSeconds: 10 }),
    () => Response.json({ latestBuild: { id: "build-1", status: "building" } }),
    "30 seconds",
  );

  assert.deepEqual(await result, { done: false, status: "building", buildId: "build-1" });
});

test("through Executor's host, waitForBuild and waitUntilReady results pass their output checks when Factory omits optional fields", async () => {
  const host = await hostFactory();
  try {
    host.answerWith((request) =>
      Response.json(new URL(request.url).pathname.startsWith("/api/v0/environments/") ? { latestBuild: { id: "build-1", status: "succeeded" } } : { status: "active", providerStatus: null }),
    );

    const build = await host.call("environments.waitForBuild", { accountId: "acc_test1", input: { environmentId: "environment-1" } });
    const computer = await host.call("computers.waitUntilReady", { accountId: "acc_test1", input: { computerId: "computer-1" } });

    assert.deepEqual(build, { ok: true, value: { done: true, status: "succeeded", buildId: "build-1" } });
    assert.deepEqual(computer, { ok: true, value: { done: true, status: "active" } });
  } finally {
    host.close();
  }
});
