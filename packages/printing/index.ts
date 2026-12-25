import { boolean, defineApp, defineProvider, header, json, mutation, type MutationContext, number, object, query, type QueryContext, router, secrets, string } from "apps";
import type { Effect } from "effect";
import { icons } from "./icon.js";
import { type PrintError, PrintService, runForAccount, serviceHost } from "./service.js";

const gateway = defineProvider({
  name: "printing gateway",
  hosts: [serviceHost],
  auth: {
    serviceToken: secrets({
      label: "Service token",
      guide: `
        A Cloudflare Access service token that the print service at ${serviceHost} admits. Its
        owner creates it in Cloudflare Zero Trust under Access, Service credentials, and gives you
        its client ID and client secret.
      `,
      fields: object({
        clientId: string({ minLength: 1, title: "Client ID", description: "The token's CF-Access-Client-Id value, ending in `.access`." }),
        clientSecret: string({ minLength: 1, title: "Client secret", description: "The token's CF-Access-Client-Secret value." }),
      }),
      request: ({ clientId, clientSecret }) => [header("cf-access-client-id", clientId), header("cf-access-client-secret", clientSecret)],
    }),
  },
  // Cloudflare checks the token on /v1/health too, so a bad token fails here without a printer request.
  async health({ account, fetch, signal }) {
    await runForAccount(account, fetch, signal, PrintService.use((service) => service.health));
  },
});

// One account, linked once for everyone who uses the app.
const requirements = { app: { accounts: { gateway } }, icons };
type Context = QueryContext<typeof requirements>;
type WriteContext = MutationContext<typeof requirements>;

const forAccount = <A>(ctx: Context | WriteContext, program: Effect.Effect<A, PrintError, PrintService>) =>
  runForAccount(ctx.app.accounts.gateway, ctx.fetch, ctx.signal, program);

const status = query(
  {
    description: `
      The printer's state (\`ready\`, \`printing\`, \`out of paper\`, \`stopped\` or \`unreachable\`), the
      printer's reasons for it, toner levels in percent, how many jobs the printer holds, and when
      the service read all this. \`print service offline\` means Cloudflare can't reach the print
      service at all.
    `,
    input: object({}),
    output: json(),
  },
  (ctx: Context) => forAccount(ctx, PrintService.use((service) => service.status)),
);

const health = query(
  {
    description: "The print service's deployed version: the git tree hash of its folder and its Node version.",
    input: object({}),
    output: json(),
  },
  (ctx: Context) => forAccount(ctx, PrintService.use((service) => service.health)),
);

// A write with no approval: the printer's owner asked for none, and clients that approve
// automatically, such as Amp in Automatic mode, would approve each print on their own anyway.
const print = mutation(
  {
    description: `
      Prints a PDF on A4, one-sided. Answers \`{ printed: true, job }\` once the printer has the job, or
      while it waits its turn. When nothing was sent it answers \`{ printed: false, refusal: { code,
      message } }\`, often with the printer's state: too_large, not_pdf, bad_options, out_of_paper,
      printer_stopped, printer_unreachable, printer_busy, rate_limited or service_offline. With
      \`check: true\` it runs every check, the printer's included, prints nothing, and answers
      \`{ printed: false, checked: true, printer }\`.
    `,
    input: object({
      file: object({
        name: string({ minLength: 1, description: "The file's name, shown in the job list and on the printer." }),
        base64: string({ minLength: 1, description: "The PDF, base64-encoded; at most 20 MiB before encoding." }),
      }),
      requestedBy: string({
        minLength: 1,
        description: "Who asked for the print, such as your thread URL and a few words. Every agent shares one account, so this is the only way to tell prints apart.",
      }),
      copies: number({ description: "1 to 10; 1 by default." }).optional(),
      colour: string({ description: "auto (the default), colour or monochrome." }).optional(),
      check: boolean({ description: "Run every check and print nothing." }).optional(),
    }),
    output: json(),
  },
  (ctx: WriteContext, input) => forAccount(ctx, PrintService.use((service) => service.print(input))),
);

const jobId = number({ description: "The job's id, as print or jobs.list returned it." });

const list = query(
  {
    description: `
      This service's jobs, newest first: each with its id, file name, copies, colour, requestedBy,
      state (queued, processing, waiting for paper, completed, cancelled, aborted, failed or
      unknown), the printer's reasons, sheets printed and the service's own times. Unfinished jobs
      are read from the printer first.
    `,
    input: object({
      limit: number({ description: "How many jobs, at most 500; 50 by default." }).optional(),
      before: number({ description: "Only jobs with an id below this, for the next page." }).optional(),
    }),
    output: json(),
  },
  (ctx: Context, input) => forAccount(ctx, PrintService.use((service) => service.listJobs(input))),
);

const get = query(
  { description: "One job, read from the printer first when it is unfinished.", input: object({ id: jobId }), output: json() },
  (ctx: Context, input) => forAccount(ctx, PrintService.use((service) => service.getJob(input.id))),
);

const cancel = mutation(
  {
    description: `
      Cancels a job that is queued, being sent or at the printer. Answers \`{ cancelled: true, job }\`, or
      \`{ cancelled: false, refusal }\` with code job_not_found, job_finished, rate_limited or
      service_offline.
    `,
    input: object({ id: jobId }),
    output: json(),
  },
  (ctx: WriteContext, input) => forAccount(ctx, PrintService.use((service) => service.cancelJob(input.id))),
);

const instructions = `
Pass the PDF to printing.print as an argument of a direct tool call. Never paste its base64 into an execute program: a program's source is capped at 65,536 characters.

A print takes 1 to 15 s, and up to about 50 s when the printer has to wake up or another job is printing. A refusal is a normal answer, not an error; the call throws only when the print service may have taken the job without confirming it.
`;

const tools = router(
  { status, health, print, jobs: router({ list, get, cancel }) },
  {
    title: "printing",
    description: "Print on an HP LaserJet Pro M276nw through its self-hosted print service.",
    icons,
    instructions,
  },
);

export default defineApp(requirements, async () => ({ tools }));
