// Runs PrintService over a fake fetch, the way the app's tools call it, and checks what each answer
// from printing.xapids.com becomes (TDD D10). Run with `bun test packages/printing`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "apps";
import { PrintService, runForAccount } from "./service.ts";

const account = { headers: () => ({ "cf-access-client-id": "synthetic-id.access", "cf-access-client-secret": "synthetic-secret" }) };

/** Calls `status` through runForAccount with printing.xapids.com answering `response`. */
const statusAnswered = (response: Response) => {
  const requests: Request[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return response;
  };
  const fetch = Object.assign(fakeFetch, { preconnect: () => {} });
  const result = runForAccount(account, fetch, new AbortController().signal, PrintService.use((service) => service.status));

  return { requests, result };
};

const ready = { state: "ready", reasons: [], toner: [{ colour: "black", percent: 60 }], queuedJobs: 0, readAt: "2026-12-24T21:00:00.000Z" };
const cloudflarePage = (status: number) => new Response("<!DOCTYPE html><title>Error 1033</title>", { status, headers: { "content-type": "text/html" } });
const serviceError = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

test("status sends GET /v1/status with the account's Access headers and returns the printer's state as read", async () => {
  const { requests, result } = statusAnswered(Response.json(ready));

  assert.deepEqual(await result, ready);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.url, "https://printing.xapids.com/v1/status");
  assert.equal(requests[0]?.headers.get("cf-access-client-id"), "synthetic-id.access");
  assert.equal(requests[0]?.headers.get("cf-access-client-secret"), "synthetic-secret");
});

test("given Cloudflare's 530 page, status answers that the print service is offline instead of failing", async () => {
  const { result } = statusAnswered(cloudflarePage(530));

  assert.deepEqual(await result, { state: "print service offline" });
});

test("given 401 from Cloudflare Access, the call rejects with ProviderError so Executor offers to reconnect", async () => {
  const { result } = statusAnswered(cloudflarePage(401));

  await assert.rejects(result, (error) => error instanceof ProviderError && error.reason === "unauthorized");
});

test("given the service's 403 caller_not_allowed, the call rejects with ProviderError forbidden", async () => {
  const { result } = statusAnswered(serviceError(403, "caller_not_allowed", "this service token may not use the print service"));

  await assert.rejects(result, (error) => error instanceof ProviderError && error.reason === "forbidden");
});

test("given a 403 that isn't caller_not_allowed, the call rejects with the status rather than asking to reconnect", async () => {
  const { result } = statusAnswered(cloudflarePage(403));

  await assert.rejects(result, (error) => !(error instanceof ProviderError) && /HTTP 403/.test(String(error)));
});

test("given the service's own error body, the call rejects with the service's code and message", async () => {
  const { result } = statusAnswered(serviceError(500, "internal", "the print service failed; see its log"));

  await assert.rejects(result, (error) => String(error).includes("internal: the print service failed; see its log"));
});

test("given a 502 page from Cloudflare, the call rejects with the status and none of the page", async () => {
  const { result } = statusAnswered(cloudflarePage(502));

  await assert.rejects(result, (error) => /HTTP 502/.test(String(error)) && !String(error).includes("Error 1033"));
});

test("given a 200 whose body isn't API v1, the call rejects instead of returning it", async () => {
  const { result } = statusAnswered(Response.json({ state: "on fire" }));

  await assert.rejects(result, (error) => String(error).includes("isn't API v1"));
});
