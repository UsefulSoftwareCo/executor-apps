// The cuts applied to upstream's skill. Identical in packages/gogcli and packages/wacli.
// Run with `bun test` on the package.
import assert from "node:assert/strict";
import { test } from "node:test";
import { upstreamBody, withUpstream } from "./upstream-skill.ts";

const upstream = `---
name: tool
description: A tool.
---

# Tool

Use this for repo work.

## Safety

- Keep this rule.
- Drop the keyring rule,
  even its second line.
- Keep this one too.

\`\`\`bash
# a shell comment, not a heading
## nor this
tool --read-only
\`\`\`

## Setup

Local only.

### Keyring

Also local.

## Checks

Prefer the CLI:

\`\`\`bash
tool list
\`\`\`

For DB health, use SQLite:

\`\`\`sql
select 1;
\`\`\`

## Release

Tag it.
`;

const cuts = { sections: ["Setup", "Release"], blocks: ["Drop the keyring"], rest: ["For DB health", "Renamed upstream"] };

test("drops the cut sections, blocks and rests, keeps fenced lines, and nests each heading one level deeper", () => {
  const { body, unmatched } = upstreamBody(upstream, cuts);
  assert.equal(
    body,
    `### Safety

- Keep this rule.
- Keep this one too.

\`\`\`bash
# a shell comment, not a heading
## nor this
tool --read-only
\`\`\`

### Checks

Prefer the CLI:

\`\`\`bash
tool list
\`\`\``,
  );
  assert.deepEqual(unmatched, ["Renamed upstream"]);
});

test("serves the app's own part with a note when upstream's skill did not load", () => {
  const skill = withUpstream("# App\n", { name: "tool", heading: "Tool's own guidance", intro: "Intro.", cuts }, undefined);
  assert.match(skill, /^# App\n\n## Tool's own guidance\n\nThe upstream skill at https:\/\/github.com\/.+\/tool could not be loaded/);
});
