// Runs an app's connection check, as Executor does, against a stand-in for the service.
import { createAppHandler, hostContext } from "apps/host";

const secret = "test-secret-token";

/** `field` is the secret's name in the sign-in method. `answer` is asked for every request the check sends. */
export const checkAccount = async (
  app: Parameters<typeof createAppHandler>[0],
  requirement: string,
  method: string,
  field: string,
  answer: (url: string) => Response,
) => {
  const handler = createAppHandler(app);
  const ask = async (command: unknown, bound: unknown) =>
    (await handler(new Request("https://app.invalid", { method: "POST", body: JSON.stringify(command) }), hostContext(bound as Parameters<typeof hostContext>[0]))).json() as Promise<any>;
  const provider = (await ask({ operation: "requirements" }, { app: {}, user: {} })).value.accounts.user[requirement].definition;
  const sent: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = request.url.replace(secret, "KEY");
      if (url === request.url && request.headers.get("authorization") !== `Bearer ${secret}`) throw new Error(`${url} was asked without the key`);
      sent.push(`${request.method} ${url}`);
      return answer(url);
    },
    { preconnect: () => {} },
  );
  try {
    const result = await ask({ operation: "account-check", requirement }, { app: {}, user: { [requirement]: { id: "acc_test", provider, method, fields: { [field]: secret } } } });
    return { ...result, sent };
  } finally {
    globalThis.fetch = real;
  }
};
