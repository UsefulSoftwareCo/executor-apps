import { defineApp, defineProvider, header, json, object, query, type QueryContext, router, secrets, string } from "apps";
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
        A Cloudflare Access service token that the print service at ${serviceHost} admits. Copy its
        client ID and client secret from the 1Password item that holds the printing gateway's
        service token (vault Executor).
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

const forAccount = <A>(ctx: Context, program: Effect.Effect<A, PrintError, PrintService>) =>
  runForAccount(ctx.app.accounts.gateway, ctx.fetch, ctx.signal, program);

const status = query(
  {
    description: `
      The printer's state (\`ready\`, \`printing\`, \`out of paper\`, \`stopped\` or \`unreachable\`), the
      printer's reasons for it, toner levels in percent, how many prints wait in the service's
      queue, and when the service read all this. \`print service offline\` means the service on
      Fleet 1 can't be reached at all.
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

const tools = router(
  { status, health },
  {
    title: "printing",
    description: "Print on Xapids' HP LaserJet Pro M276nw through the print service on Fleet 1.",
    icons,
  },
);

export default defineApp(requirements, async () => ({ tools }));
