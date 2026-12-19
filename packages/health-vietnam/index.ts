import { defineApp, router, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

// Public server: it answers without credentials, so no account is declared.
const url = "https://healthvietnam.com/mcp";

export default defineApp({ user: { accounts: {} }, icons }, async ({ signal }) => ({
  tools: router(
    withApprovals(
      await mcpRouter({ url, ...(signal === undefined ? {} : { signal }) }),
      (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
    ),
    {
      title: "Health Vietnam",
      description:
        "Bilingual Vietnamese/English clinical guides, medical hubs, directory/jobs search, WHO Asia-Pacific BMI/TDEE, and CKD-EPI 2021/HbA1c/FIB-4 calculators.",
      icons,
    },
  ),
}));
