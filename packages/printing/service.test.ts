// Runs PrintService over a fake fetch, the way the app's tools call it, and checks what each answer
// from printing.xapids.com becomes (TDD D10). Run with `bun test packages/printing`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "apps";
import { type Effect } from "effect";
import { type PrintError, type PrintInput, PrintService, runForAccount } from "./service.ts";

const account = { headers: () => ({ "cf-access-client-id": "synthetic-id.access", "cf-access-client-secret": "synthetic-secret" }) };

/** Runs \`program\` through runForAccount with printing.xapids.com answering \`respond()\`. */
const answered = <A>(respond: () => Response | Promise<Response>, program: Effect.Effect<A, PrintError, PrintService>) => {
  const requests: Request[] = [];
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return respond();
  };
  const fetch = Object.assign(fakeFetch, { preconnect: () => {} });
  const result = runForAccount(account, fetch, new AbortController().signal, program);

  return { requests, result };
};

const statusAnswered = (response: Response) => answered(() => response, PrintService.use((service) => service.status));

const printInput: PrintInput = { file: { name: "invoice.pdf", base64: "JVBERi0xLjcK" }, requestedBy: "T-test invoices", copies: 2, colour: "monochrome" };

const printAnswered = (respond: () => Response | Promise<Response>, input: PrintInput = printInput) =>
  answered(respond, PrintService.use((service) => service.print(input)));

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

test("print sends the base64 unchanged as a text/plain body, with the options in the query", async () => {
  const job = { printed: true, job: { id: 7, state: "processing" } };
  const { requests, result } = printAnswered(() => Response.json(job));

  assert.deepEqual(await result, job);

  const request = requests[0];
  const url = new URL(request?.url ?? "");

  assert.equal(request?.method, "POST");
  assert.equal(url.pathname, "/v1/print");
  assert.deepEqual(Object.fromEntries(url.searchParams), { name: "invoice.pdf", requested_by: "T-test invoices", copies: "2", colour: "monochrome" });
  assert.equal(request?.headers.get("content-type"), "text/plain");
  assert.equal(await request?.text(), "JVBERi0xLjcK");
});

test("given the service's refusal, print returns it as the answer", async () => {
  const refused = { printed: false, refusal: { code: "out_of_paper", message: "the printer is out of paper: load A4 paper in tray 1" }, printer: { state: "out of paper" } };
  const { result } = printAnswered(() => Response.json(refused));

  assert.deepEqual(await result, refused);
});

test("given 429, print answers a rate_limited refusal instead of failing", async () => {
  const { result } = printAnswered(() => Response.json({ error: { code: "rate_limited", message: "more than 60 calls a minute" } }, { status: 429 }));

  assert.deepEqual(await result, { printed: false, refusal: { code: "rate_limited", message: "print service print: rate_limited: more than 60 calls a minute" } });
});

test("given Cloudflare's 530, print answers a service_offline refusal", async () => {
  const { result } = printAnswered(() => cloudflarePage(530));

  assert.deepEqual(await result, { printed: false, refusal: { code: "service_offline", message: "print service offline: Cloudflare can't reach the print service on Fleet 1" } });
});

test("given 504, 502, 524 or no answer, print fails as an unknown outcome that says how to check", async () => {
  const answers = [() => serviceError(504, "outcome_unknown", "the printer did not answer"), () => cloudflarePage(502), () => cloudflarePage(524), () => Promise.reject(new TypeError("fetch failed"))];

  for (const respond of answers) {
    const { result } = printAnswered(respond);

    await assert.rejects(result, (error) => String(error).includes("PrintOutcomeUnknown") && String(error).includes("printing.jobs.list"));
  }
});

test("given 504 for a check, print fails without claiming a job may exist", async () => {
  const { result } = printAnswered(() => cloudflarePage(504), { ...printInput, check: true });

  await assert.rejects(result, (error) => String(error).includes("PrintingFailed") && !String(error).includes("printing.jobs.list"));
});

test("given any other status, print fails with the service's message", async () => {
  const { result } = printAnswered(() => serviceError(500, "internal", "the print service failed; see its log"));

  await assert.rejects(result, (error) => String(error).includes("PrintingFailed") && String(error).includes("internal: the print service failed; see its log"));
});

test("jobs.list sends limit and before in the query and returns the jobs as the service wrote them", async () => {
  const jobs = { jobs: [{ id: 3, state: "completed" }, { id: 2, state: "aborted", reasons: ["aborted-by-system"] }] };
  const { requests, result } = answered(() => Response.json(jobs), PrintService.use((service) => service.listJobs({ limit: 2, before: 4 })));

  assert.deepEqual(await result, jobs);
  assert.equal(requests[0]?.url, "https://printing.xapids.com/v1/jobs?limit=2&before=4");
});

test("given Cloudflare's 530, jobs.list fails as print service offline rather than answering", async () => {
  const { result } = answered(() => cloudflarePage(530), PrintService.use((service) => service.listJobs({})));

  await assert.rejects(result, (error) => String(error).includes("PrintServiceOffline"));
});

test("given 404 job_not_found, jobs.get fails with the service's message", async () => {
  const { requests, result } = answered(() => serviceError(404, "job_not_found", "there is no job 99"), PrintService.use((service) => service.getJob(99)));

  await assert.rejects(result, (error) => String(error).includes("job_not_found: there is no job 99"));
  assert.equal(requests[0]?.url, "https://printing.xapids.com/v1/jobs/99");
});

test("jobs.cancel posts to the job's cancel route and returns a refusal as the answer", async () => {
  const refused = { cancelled: false, refusal: { code: "job_finished", message: "job 3 has already ended: completed" } };
  const { requests, result } = answered(() => Response.json(refused), PrintService.use((service) => service.cancelJob(3)));

  assert.deepEqual(await result, refused);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.url, "https://printing.xapids.com/v1/jobs/3/cancel");
});

test("given 530 or 504, jobs.cancel answers service_offline or fails as an unknown outcome", async () => {
  const offline = answered(() => cloudflarePage(530), PrintService.use((service) => service.cancelJob(3)));
  const unknown = answered(() => cloudflarePage(504), PrintService.use((service) => service.cancelJob(3)));

  assert.deepEqual(await offline.result, { cancelled: false, refusal: { code: "service_offline", message: "print service offline: Cloudflare can't reach the print service on Fleet 1" } });
  await assert.rejects(unknown.result, (error) => String(error).includes("PrintOutcomeUnknown") && String(error).includes("printing.jobs.get"));
});
