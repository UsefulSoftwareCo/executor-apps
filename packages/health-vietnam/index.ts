import { defineApp, router, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

// Public server: it answers without credentials, so no account is declared.
const url = "https://healthvietnam.com/mcp";

export default defineApp({ user: { accounts: {} }, icons }, async ({ cache, signal }) => ({
  tools: router(
    withApprovals(
      // The server limits how often it may be asked, so its tool list is kept between calls.
      await mcpRouter({ url, cache, signal }),
      (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
    ),
    {
      title: "Health Vietnam",
      description:
        "Health articles, calculators, and a directory of clinics and jobs in Vietnam, from healthvietnam.com. For information only, not medical advice: Executor has not checked the content. Do not send personal health information.",
      instructions:
        "The server allows about 12 requests a minute, and one tool call uses about three. Make few calls, one after the other, and wait a minute when it answers that it is limiting requests. Give the page a result came from, and say that it is not medical advice.",
      icons,
    },
  ),
}));
