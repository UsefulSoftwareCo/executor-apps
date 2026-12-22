// The legacy readiness list on app.factory.ai and the automation webhook receiver, two routes
// Factory documents outside its spec (TDD D10).
import { json, mutation, number, object, query, record, string } from "apps";
import { Effect, Option, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { type FactoryAccount, FactoryApi, InvalidInput, runTool } from "./factory-api.js";
import { regionHost } from "./spec.js";

const AnyObject = Schema.Record(Schema.String, Schema.Json);

/** The legacy readiness route has no EU host Factory documents, so it always calls app.factory.ai. */
const legacyReportsUrl = "https://app.factory.ai/api/organization/agent-readiness-reports";

export const listLegacyReports = Effect.fn("factory.listLegacyReports")(function* (input: {
  readonly repoId?: string | undefined;
  readonly limit?: number | undefined;
  readonly startAfter?: string | undefined;
}) {
  const api = yield* FactoryApi;
  return yield* api.get(legacyReportsUrl, input, AnyObject);
});

export const listLegacyReportsTool = (account: FactoryAccount) =>
  query(
    {
      description:
        "List the organization's agent readiness reports through Factory App's own route (https://docs.factory.com/api-reference/readiness-reports-app.md). " +
        "api.readinessReports.listReadinessReports is the same list on api.factory.ai.",
      input: object({
        repoId: string({ description: "Only reports for this repository ID." }).optional(),
        limit: number({ description: "Most reports to return (positive)." }).optional(),
        startAfter: string({ description: "Report ID to continue after." }).optional(),
      }),
      output: record(json()),
    },
    (ctx, input) => runTool(ctx, account, listLegacyReports(input)),
  );

const webhookPath = "/api/webhooks/automations/";
/** What follows the receiver path: `<orgId>/<automationId>` in the URLs Factory hands out. */
const webhookIdPattern = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)?$/;

/** The receiver URL for a webhook id, or for Factory's full webhook URL; any other host is refused. */
const webhookUrl = (webhook: string, region: FactoryAccount["region"]) => {
  const value = webhook.trim();
  if (webhookIdPattern.test(value)) return Effect.succeed(`https://${regionHost(region)}${webhookPath}${value}`);
  const parsed = Option.liftThrowable((text: string) => new URL(text))(value);
  const id = Option.isSome(parsed) ? parsed.value.pathname.slice(webhookPath.length) : "";
  if (
    Option.isSome(parsed) &&
    parsed.value.protocol === "https:" &&
    (parsed.value.hostname === "api.factory.ai" || parsed.value.hostname === "api.eu.factory.ai") &&
    parsed.value.pathname.startsWith(webhookPath) &&
    webhookIdPattern.test(id)
  )
    return Effect.succeed(`https://${parsed.value.hostname}${webhookPath}${id}`);
  return Effect.fail(new InvalidInput({ message: `Pass Factory's webhook URL (https://api.factory.ai${webhookPath}<orgId>/<automationId>) or the part after ${webhookPath}, not "${webhook}".` }));
};

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/**
 * Posts one delivery to an automation's webhook, as an outside sender would: with the webhook's
 * secret in X-Webhook-Secret and no Factory key.
 */
export const sendWebhook = Effect.fn("factory.sendWebhook")(function* (
  input: { readonly webhook: string; readonly secret: string; readonly body?: Schema.Json | undefined },
  region: FactoryAccount["region"],
) {
  const api = yield* FactoryApi;
  const url = yield* webhookUrl(input.webhook, region);
  const bytes = yield* api.withoutKey(
    HttpClientRequest.post(url).pipe(HttpClientRequest.setHeader("X-Webhook-Secret", input.secret), HttpClientRequest.bodyJsonUnsafe(input.body ?? {})),
  );
  return Option.getOrElse(decodeAnswer(new TextDecoder().decode(bytes)), () => null);
});

export const sendWebhookTool = (account: FactoryAccount) =>
  mutation(
    {
      description:
        "Send one delivery to an automation's inbound webhook, starting a run as an outside sender would. " +
        "Takes the secret Factory showed when the webhook was created or rotated (api.automations.rotateAutomationWebhook makes a new one); the Factory key isn't sent. " +
        "Factory answers before the run starts; bodies over 200 KiB get 413, and each URL accepts 60 deliveries a minute.",
      input: object({
        webhook: string({ minLength: 1, description: "The webhook URL Factory returned when the webhook was created or rotated, or its part after /api/webhooks/automations/." }),
        secret: string({ minLength: 1, description: "The webhook secret, sent as X-Webhook-Secret." }),
        body: json().optional(),
      }),
      output: json(),
    },
    (ctx, input) => runTool(ctx, account, sendWebhook(input, account.region)),
  );
