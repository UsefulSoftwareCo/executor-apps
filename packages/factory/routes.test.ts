// The hand-written routes outside Factory's spec, and the full set of hand-written tools. Run with `bun test packages/factory`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect } from "effect";
import { hostFactory, withFakeFactory } from "./fake-factory.ts";
import { getAnalytics } from "./analytics.ts";
import { sendWebhook } from "./routes.ts";

// The part after /api/webhooks/automations/ in a webhook URL Factory returns: <orgId>/<automationId>.
const webhookId = "orgAbc123/df6ec383-2ff6-4586-8ee6-150cbe42e8ea";
const webhookSecret = "synthetic-webhook-secret";

test("given a webhook URL on another host, sendWebhook refuses before any request", async () => {
  const { provide, requests } = withFakeFactory(() => Response.json({ received: true }));

  const failure = await Effect.runPromise(
    Effect.flip(provide(sendWebhook({ webhook: `https://evil.example/api/webhooks/automations/${webhookId}`, secret: webhookSecret }, "us"))),
  );

  assert.deepEqual([failure._tag, requests.length], ["InvalidInput", 0]);
});

test("given Factory's full webhook URL, sendWebhook posts to that URL", async () => {
  const { provide, requests } = withFakeFactory(() => Response.json({ received: true }));

  await Effect.runPromise(provide(sendWebhook({ webhook: `https://api.factory.ai/api/webhooks/automations/${webhookId}`, secret: webhookSecret }, "us")));

  assert.equal(requests[0]?.url, `https://api.factory.ai/api/webhooks/automations/${webhookId}`);
});

test("given a webhook id on an EU account, sendWebhook posts the body to the EU receiver with the secret and without the Factory key", async () => {
  const { provide, requests } = withFakeFactory(() => Response.json({ received: true }), { region: "eu" });
  const event = { event: "deploy", ref: "main" };

  const answer = await Effect.runPromise(provide(sendWebhook({ webhook: webhookId, secret: webhookSecret, body: event }, "eu")));

  assert.deepEqual(answer, { received: true });
  const [delivery] = requests;
  assert.equal(delivery?.url, `https://api.eu.factory.ai/api/webhooks/automations/${webhookId}`);
  assert.deepEqual([delivery?.headers.get("x-webhook-secret"), delivery?.headers.get("authorization")], [webhookSecret, null]);
  assert.deepEqual(await delivery?.json(), event);
});

test("an analytics call sends only the documented fields the agent set", async () => {
  const { provide, requests } = withFakeFactory(() => Response.json({ data: [], meta: {} }));

  await Effect.runPromise(provide(getAnalytics("/activity", { startDate: "2026-12-01", endDate: "2026-12-18", group_by: undefined })));

  assert.equal(requests[0]?.url, "https://api.factory.ai/api/v1/analytics/activity?startDate=2026-12-01&endDate=2026-12-18");
});

test("the app lists exactly the 17 hand-written tools beside api, and only the two that send data are writes", async () => {
  const host = await hostFactory();
  try {
    const tools = (await host.tools()).filter((tool) => !tool.name.startsWith("api."));
    const handWritten = tools.map((tool) => tool.name);
    const writes = tools.filter((tool) => !tool.readOnly).map((tool) => tool.name);

    assert.deepEqual(handWritten.sort(), [
      "analytics.getActivity",
      "analytics.getCostByUser",
      "analytics.getMyCost",
      "analytics.getProductivity",
      "analytics.getProjects",
      "analytics.getPullRequests",
      "analytics.getSessions",
      "analytics.getTickets",
      "analytics.getTools",
      "automations.sendWebhook",
      "automations.waitForRun",
      "computers.downloadFile",
      "computers.uploadFile",
      "computers.waitUntilReady",
      "environments.waitForBuild",
      "readinessReports.listLegacyReports",
      "sessions.waitForTurn",
    ]);
    assert.deepEqual(writes.sort(), ["automations.sendWebhook", "computers.uploadFile"]);
  } finally {
    host.close();
  }
});
