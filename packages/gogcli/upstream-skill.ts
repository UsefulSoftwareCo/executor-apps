// The app's skill is its own part, skills/<app>/SKILL.md, followed by the upstream CLI's skill.
// agent-environments' sync keeps upstream's skill, with its overlays, in
// .generated/executor-app-skills/<name>/ on main, and every skill read takes it from there, so a
// change upstream reaches the app without a deploy. Identical copies live in packages/gogcli and
// packages/wacli; change both.
import { type AccountOf, defineProvider, oauth2, object, secrets, string } from "apps";
import { folderSkills, githubSkills, type Skill, type SkillFile } from "apps/skills";

/**
 * The provider of Executor's GitHub app and the Global Skills app: name and auth decide the
 * provider ID, so an account linked there links here. The hosts are the ones githubSkills reads.
 */
export const github = defineProvider({
  name: "GitHub",
  hosts: ["api.github.com", "api.githubcopilot.com", "github.com", "raw.githubusercontent.com"],
  auth: {
    oauth: oauth2({
      authorizationUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      tokenEndpointAuthMethod: "client_secret_post",
      scopes: [],
    }),
    token: secrets({
      label: "Personal access token",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
});

type GitHubAccount = AccountOf<typeof github>;

/** Upstream text that doesn't apply through the gateway, named by how it starts upstream. */
export interface Cuts {
  /** `## ` sections dropped whole, subsections included, by heading text. */
  readonly sections: readonly string[];
  /** Paragraphs and list items dropped, by their first words (a list item's without its `- `). */
  readonly blocks: readonly string[];
  /** Blocks dropped together with the rest of their section, by their first words. */
  readonly rest: readonly string[];
}

export interface Upstream {
  /** The folder name under .generated/executor-app-skills/. */
  readonly name: string;
  /** The heading over upstream's text in the app's skill. */
  readonly heading: string;
  /** What the app's reader needs to know before upstream's text, such as how its examples map to tools. */
  readonly intro: string;
  readonly cuts: Cuts;
}

const repo = "Xandru-Industries/agent-environments";
const folder = ".generated/executor-app-skills";

const lead = (line: string) => line.replace(/^(?:- |\d+\. )/, "");

/**
 * Markdown as blocks: headings, paragraphs, list items with their indented lines, fenced code and
 * blank lines. A `#` inside a fence is code, never a heading.
 */
const blocksOf = (markdown: string): string[][] => {
  const blocks: string[][] = [];
  let fence: string | undefined;
  let open = false;
  for (const line of markdown.split("\n")) {
    if (fence !== undefined) {
      blocks.at(-1)!.push(line);
      if (line.trim().startsWith(fence)) fence = undefined;
      continue;
    }
    const opens = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    const continues = open && line.trim() !== "" && opens === undefined && !/^(?:#{1,6} |- |\d+\. )/.test(line);
    if (continues) {
      blocks.at(-1)!.push(line);
      continue;
    }
    blocks.push([line]);
    fence = opens;
    open = opens === undefined && line.trim() !== "" && !line.startsWith("#");
  }
  return blocks;
};

/**
 * Upstream's skill without its frontmatter, title and opening paragraphs, and without the cuts,
 * each heading one level deeper so it sits under the app's heading. Also returns the cuts that
 * matched nothing: upstream has moved or reworded that text.
 */
export const upstreamBody = (skill: string, cuts: Cuts): { readonly body: string; readonly unmatched: readonly string[] } => {
  const used = new Set<string>();
  const kept: string[] = [];
  let dropping = true;
  for (const block of blocksOf(skill.replace(/^---\n[\s\S]*?\n---\n/, ""))) {
    const first = block[0]!;
    const section = /^## (.+)$/.exec(first)?.[1]?.trim();
    if (section !== undefined) {
      dropping = cuts.sections.includes(section);
      if (dropping) used.add(section);
    } else if (!dropping) {
      const rest = cuts.rest.find((cut) => lead(first).startsWith(cut));
      if (rest !== undefined) {
        used.add(rest);
        dropping = true;
      }
    }
    if (dropping) continue;
    const cut = cuts.blocks.find((cut) => lead(first).startsWith(cut));
    if (cut !== undefined) {
      used.add(cut);
      continue;
    }
    kept.push(...(/^#{1,5} /.test(first) ? [`#${first}`] : block));
  }
  const body = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { body, unmatched: [...cuts.sections, ...cuts.blocks, ...cuts.rest].filter((cut) => !used.has(cut)) };
};

/** The app's skill with upstream's text appended; `upstream` is undefined when it could not load. */
export const withUpstream = (own: string, source: Upstream, upstream: string | undefined): string => {
  const url = `https://github.com/${repo}/tree/main/${folder}/${source.name}`;
  const text =
    upstream === undefined
      ? `The upstream skill at ${url} could not be loaded just now. Read the skill again later; until then, use each tool's help.`
      : `${source.intro}\n\n${upstreamBody(upstream, source.cuts).body}`;
  return `${own.trimEnd()}\n\n## ${source.heading}\n\n${text}\n`;
};

/**
 * The app's skills: each packaged one, and the one named `app` with upstream's skill appended.
 * Pass `skills: []` beside it, so the packaged copy isn't served twice.
 */
export const appSkills = async (
  ctx: { readonly files: readonly SkillFile[]; readonly fetch: typeof globalThis.fetch; readonly signal: AbortSignal; readonly cache: Parameters<typeof githubSkills>[0]["cache"] },
  account: GitHubAccount,
  app: string,
  source: Upstream,
): Promise<readonly Skill[]> => {
  const upstream = await githubSkills({
    repo,
    path: `${folder}/${source.name}`,
    ref: "main",
    account,
    token: account.method === "oauth" ? account.fields.access_token : account.fields.token,
    fetch: ctx.fetch,
    signal: ctx.signal,
    cache: ctx.cache,
  }).then(
    (skills) => skills.find((skill) => skill.name === source.name)?.files.find((file) => file.path === "SKILL.md")?.content,
    () => undefined,
  );
  return (await folderSkills({ files: ctx.files })).map((skill) =>
    skill.name !== app
      ? skill
      : { ...skill, files: skill.files.map((file) => (file.path === "SKILL.md" ? { ...file, content: withUpstream(file.content, source, upstream) } : file)) },
  );
};
