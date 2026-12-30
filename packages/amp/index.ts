import { accountRouter, defineApp, router, withApprovals } from "apps";
import { liveOpenapiRouter } from "apps/openapi";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";
import { ampFetch, loadDocument, options, parameterDefaults } from "./openapi.js";
import { amp, ampWorkspace } from "./provider.js";

const requirements = { user: { accounts: { amp: amp.many(), workspace: ampWorkspace.many() } }, icons };

export default defineApp(requirements, async ({ user, cache, fetch, signal }) => {
  const accounts = [...(user?.accounts.amp ?? []), ...(user?.accounts.workspace ?? [])];
  // Without the tagged document, the tools still work but report errors without Amp's reason.
  const document = accounts.length > 0 ? await loadDocument(cache).catch(() => undefined) : undefined;
  const source = document ? { document } : options.source;
  return {
    tools: router(
      {
        api: router(
          await accountRouter(
            accounts,
            (account) =>
              withApprovals(
                liveOpenapiRouter({ ...options, source, parameterDefaults, fetch: ampFetch(fetch), cache, signal, account }),
                (tool) => (tool.kind === "mutation" ? always() : undefined),
              ),
            { signal },
          ),
          {
            title: "Amp API",
            description:
              "Every Amp External API operation the account's credential can call: threads, messages, workspace members, projects and repositories, groups, entitlements, model provider keys and analytics.",
          },
        ),
      },
      {
        title: "Amp",
        description:
          "Start Amp threads, send follow-ups, read threads, and administer Amp workspaces.",
        instructions:
          "Two kinds of account: an Amp personal access token starts threads and posts messages, as its owner and with their Amp credits; an Amp workspace application reads and manages the whole workspace but cannot start threads. " +
          "Start a thread with api.threads.v2ThreadsCreate ({ body: { message, project? } }), follow it with api.threads.v2ThreadsMetadataGet until agentState.state is idle (unset until the agent first reports), read replies with api.threads.v2ThreadsMessagesList, and send a follow-up with api.threads.v2ThreadsMessagesCreate.",
        icons,
      },
    ),
  };
});
