// Test support: runs the Factory app in-process through the `apps` host handler, with Factory
// replaced by a fake fetch. The spec is a three-operation excerpt of Factory's own, keeping its
// error declarations. Keys are synthetic; no test reaches the network. Imported only by tests.
import assert from "node:assert/strict";
import { createAppHandler, hostContext, isolatedCacheSession } from "apps/host";
import type { JsonObject } from "apps";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { FactoryApi } from "./factory-api.ts";
import { specUrl } from "./spec.ts";

const problemDetails = { $ref: "#/components/schemas/ErrorResponse" };
const json = (schema: JsonObject) => ({ content: { "application/json": { schema } } });

/** Three of Factory's operations with the error responses Factory declares for them (research P2). */
export const factorySpecExcerpt: JsonObject = {
  openapi: "3.1.0",
  info: { title: "Factory API", version: "0.1.0" },
  servers: [{ url: "https://api.factory.ai/" }],
  security: [{ BearerAuth: [] }],
  paths: {
    "/api/v0/organization/audit": {
      get: {
        operationId: "listOrganizationAuditEvents",
        tags: ["Organization"],
        summary: "List organization audit events",
        responses: {
          "200": { description: "Audit events", ...json({ type: "object", properties: { events: { type: "array" } } }) },
          "402": { description: "Payment required", ...json({ $ref: "#/components/schemas/AuditLogErrorResponse" }) },
          "413": {
            description: "Too large",
            content: {
              "application/json": { schema: { oneOf: [problemDetails, { $ref: "#/components/schemas/PlatformJsonContentTooLargeResponse" }] } },
              "text/plain": { schema: { type: "string" } },
            },
          },
          "451": { description: "Other region", ...json(problemDetails) },
        },
      },
    },
    "/api/v0/sessions/search": {
      post: {
        operationId: "searchSessions",
        tags: ["Sessions"],
        summary: "Search sessions",
        requestBody: { required: true, ...json({ type: "object", properties: { query: { type: "string" } }, required: ["query"] }) },
        responses: { "200": { description: "Matches", ...json({ type: "object" }) }, "400": { description: "Bad", ...json(problemDetails) } },
      },
    },
    "/api/v0/computers": {
      post: {
        operationId: "createComputer",
        tags: ["Computers"],
        summary: "Create a computer",
        requestBody: { required: true, ...json({ type: "object", properties: { name: { type: "string" } }, required: ["name"] }) },
        responses: { "201": { description: "Created", ...json({ type: "object" }) }, "409": { description: "Conflict", ...json(problemDetails) } },
      },
    },
  },
  components: {
    securitySchemes: { BearerAuth: { type: "http", scheme: "bearer" } },
    schemas: {
      ErrorResponse: {
        type: "object",
        required: ["detail", "status", "title"],
        properties: { detail: { type: "string" }, status: { type: "integer" }, title: { type: "string" }, code: { type: "string" } },
      },
      AuditLogErrorResponse: {
        type: "object",
        required: ["detail", "status", "title", "code"],
        properties: { detail: { type: "string" }, status: { type: "integer" }, title: { type: "string" }, code: { type: "string" } },
      },
      PlatformJsonContentTooLargeResponse: {
        type: "object",
        properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } },
      },
    },
  },
};

/** Every operationId in Factory's live spec on 2026-12-19 (150). */
export const factoryOperationIds = [
  "answerSessionElicitation", "bulkCreateComputers", "bulkDeleteComputers", "cancelEnvironmentBuild",
  "completeComputerFileUpload", "createAgentProfile", "createAutomation", "createComputer",
  "createComputerFileDownload", "createComputerFileUpload", "createEnvironment", "createMachineTemplate",
  "createServiceAccount", "createServiceAccountApiKey", "createServiceAccountConnectorLink", "createSession",
  "createWikiRun", "createWikiVideoUploadUrl", "createWorkstream", "deleteAgentProfile", "deleteAutomation",
  "deleteComputer", "deleteEnvironment", "deleteMachineTemplate", "deleteServiceAccount",
  "deleteServiceAccountGitCredential", "deleteSession", "deleteWikiRun", "disconnectServiceAccountConnector",
  "duplicateAgentProfile", "editAutomationMemory", "editAutomationSkill", "ensureDefaultEnvironment",
  "executeDroidTurn", "exportWikiRun", "getAgentProfile", "getAnalyticsTokens", "getAutomation", "getAutomationHealth",
  "getAutomationMemoryFile", "getAutomationOrgDefaultTarget", "getAutomationRunStats", "getAutomationSkillFile",
  "getBillingTokenLimits", "getComputer", "getComputerAccess", "getComputerByName", "getComputerMetrics",
  "getEnterpriseControls", "getEnvironment", "getEnvironmentBuildAttemptDiagnostics", "getEnvironmentBuildDiagnostics",
  "getGlobalLimit", "getGroupLimits", "getHealth", "getMachineTemplate", "getMessage", "getMessages",
  "getReadinessReport", "getServiceAccount", "getSession", "getSharedUserLimits", "getUserLimits", "getWhoami",
  "getWikiPage", "getWikiRun", "getWikiUploadAccess", "interruptSession", "inviteUser", "listAgentProfiles",
  "listAnalyticsUsers", "listAutomationMemory", "listAutomationRunAlerts", "listAutomationRuns",
  "listAutomationSkills", "listAutomationSlackDeliveries", "listAutomationWebhookDeliveries", "listAutomations",
  "listAvailableComputerProviders", "listChildSessions", "listCiAutomationJobs", "listCiAutomationRuns",
  "listCiEligibleRepositories", "listCiRepositoryOwners", "listComputerSecrets", "listComputers",
  "listEnterpriseControlChangeHistory", "listEnvironmentBuildStatuses", "listEnvironmentSources", "listEnvironments",
  "listHomeWorkstreams", "listMachineTemplates", "listOrganizationApiKeys", "listOrganizationAuditEvents",
  "listOrganizationComputerSecrets", "listOrganizationGroups", "listOrganizationSignInEvents", "listOrganizationUsers",
  "listReadinessReports", "listServiceAccountApiKeys", "listServiceAccountConnectors",
  "listServiceAccountGitCredentials", "listServiceAccountRunAsOptions", "listServiceAccounts",
  "listSessionElicitations", "listSessions", "listUserOrganizations", "listWikiRunHistory", "listWikiRuns",
  "listWorkstreams", "openCiWorkflowPullRequest", "postMessage", "recordComputerActivity",
  "recordRemoteDelegationEvent", "refreshComputer", "removeUser", "restartComputer", "retryEnvironmentBuild",
  "retryInstallDeps", "revokeServiceAccountApiKey", "rotateAutomationWebhook", "rotateServiceAccountApiKey",
  "runAutomation", "scanCiRepositories", "searchSessions", "searchWikiRun", "setDefaultEnvironment", "setGlobalLimit",
  "setGroupLimits", "setServiceAccountAccess", "setServiceAccountGitCredential", "setServiceAccountLock",
  "setServiceAccountOwners", "setSharedUserLimits", "setUserLimits", "startAutomationEditSession",
  "startAutomationSetupSession", "updateAgentProfile", "updateAutomation", "updateAutomationRunOutcome",
  "updateComputer", "updateComputerAccess", "updateComputerSecrets", "updateEnvironment", "updateMachineTemplate",
  "updateOrganizationComputerSecrets", "updateServiceAccount", "updateSession", "updateWikiRunPrivacy",
  "verifyActAsGrant",
] as const;

/** A host cache kept in memory for one test. */
const memoryCache = () => {
  const store = new Map<string, unknown>();
  const reply = (command: any): unknown => {
    switch (command.operation) {
      case "read":
        return command.keys.map((key: string) => store.get(key) ?? null);
      case "acquire":
        return { entry: store.get(command.key) ?? null, lease: "lease", reads: (command.reads ?? []).map((key: string) => store.get(key) ?? null) };
      case "claim":
        return "lease";
      case "publish":
        store.set(command.key, command.entry);
        return true;
      case "write":
        for (const entry of command.entries) store.set(entry.key, entry.entry);
        return null;
      case "invalidate":
        store.delete(command.key);
        return null;
      default:
        return null;
    }
  };
  return isolatedCacheSession(async (command) => ({ ok: true, value: reply(command) })).cache;
};

export const syntheticKey = "fk-synthetic-test-key";

/** A host result: `{ ok: true, value }` or `{ ok: false, error: { _tag, ... } }`. */
export type Result =
  | { readonly ok: true; readonly value: any }
  | { readonly ok: false; readonly error: { readonly _tag: string } & Record<string, any> };

/** How the fake Factory answers one request; the spec URL is answered before this is asked. */
export type Answer = (request: Request) => Response | Promise<Response>;

/**
 * The Factory app in an in-process host with one synthetic account in `region`. Factory's hosts
 * answer through `answer`; every other host is refused.
 */
export const hostFactory = async ({ region = "us" }: { readonly region?: string } = {}) => {
  const app = (await import("./index.ts")).default;
  const handler = createAppHandler(app);
  const requests: Request[] = [];
  let answer: Answer = () => Response.json({});
  const realFetch = globalThis.fetch;
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === specUrl) return Response.json(factorySpecExcerpt);
    const { hostname } = new URL(request.url);
    if (!hostname.endsWith("factory.ai") && !hostname.endsWith("amazonaws.com")) throw new Error(`fake Factory refused ${request.url}`);
    requests.push(request.clone());
    return answer(request);
  };
  globalThis.fetch = Object.assign(fakeFetch, { preconnect: () => {} }) as typeof fetch;
  const cache = memoryCache();
  const post = async (command: unknown, context: unknown): Promise<Result> =>
    (await handler(new Request("http://app.invalid/", { method: "POST", body: JSON.stringify(command) }), context as never)).json();
  const declared = await post({ operation: "requirements" }, hostContext({ app: {}, user: {} } as never));
  assert.ok(declared.ok, "requirements failed");
  const { definition } = declared.value.accounts.user.factory;
  const account = { id: "acc_test1", provider: definition, method: "apiKey", generation: 1, fields: { token: syntheticKey, region } };
  const context = { ...hostContext({ app: {}, user: { factory: [account] } } as never), cache };
  return {
    requests,
    answerWith: (next: Answer) => {
      answer = next;
    },
    tools: async (): Promise<readonly { name: string; readOnly: boolean; description: string }[]> => {
      const listed = await post({ operation: "inspect", detail: "summary" }, context);
      assert.ok(listed.ok, `inspect failed: ${JSON.stringify(listed)}`);
      return listed.value.tools;
    },
    /** Runs a tool; with `approve`, the host passes the approval a person would have given. */
    call: (tool: string, input: unknown, { approve = false }: { readonly approve?: boolean } = {}) =>
      post({ operation: "call", tool, input }, approve ? { ...context, approval: { tool, input } } : context),
    close: () => {
      globalThis.fetch = realFetch;
    },
  };
};

/**
 * Provides the real FactoryApi to `program`, over a fake Factory that answers each request with
 * `answer`. Requests are recorded in `requests`.
 */
export const withFakeFactory = (answer: Answer, { region = "us" }: { readonly region?: "us" | "eu" } = {}) => {
  const requests: Request[] = [];
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      return answer(request);
    },
    { preconnect: () => {} },
  );
  const provide = <A, E>(program: Effect.Effect<A, E, FactoryApi>) =>
    program.pipe(
      Effect.provide(FactoryApi.layer({ token: syntheticKey, region }).pipe(Layer.provide(FetchHttpClient.layer))),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  return { requests, fetch, provide };
};

/** A Factory problem-details refusal. */
export const problem = (status: number, detail: string) => Response.json({ detail, status, title: "Refused" }, { status });
