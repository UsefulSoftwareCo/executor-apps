// The curated, agent-shaped tools: search/read/readIndexed/outline/createFromMarkdown/
// replaceSection/appendMarkdown + native anchored comments and suggestions, all with
// tiered approvals. The raw Docs API stays available under `api`.
import { array, boolean, decodeJson, json, mutation, number, object, query, string } from "apps";
import { always, never } from "apps/operations/approval";
import { compileMarkdown } from "./markdown.js";
import { bodyBlocks, flattenTabs, outlineFromBlocks, tabMarkdown } from "./serialize.js";
import type { CuratedAccount } from "./types.js";

const docs = "https://docs.googleapis.com/v1/documents";
const drive = "https://www.googleapis.com/drive/v3";

type Fetch = typeof fetch;

/** Context the curated tools run with. */
export interface CuratedContext {
  readonly fetch: Fetch;
  readonly signal: AbortSignal | undefined;
}

/** One linked account resolved for a call. */
interface Resolved {
  account: CuratedAccount;
  email: string;
}

/** The curated tools accept readonly account arrays (defineApp provides them). */
export type CuratedAccounts = readonly CuratedAccount[];

const documentId = string({ minLength: 1, description: "The document ID (from search, read links, or a Docs URL)." });
const accountEmail = string().optional();
const revisionInput = string().optional();
const modeInput = string({ description: "EDIT applies changes directly; SUGGEST proposes them as tracked suggestions for review. Default SUGGEST." }).optional();

// ---- Google helpers ----

async function gfetch(ctx: CuratedContext, token: string, url: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  return ctx.fetch(url, {
    method: init.method ?? "GET",
    signal: ctx.signal,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function gjson(ctx: CuratedContext, token: string, url: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
  const response = await gfetch(ctx, token, url, init);
  return decodeJson(response, json());
}

async function gtext(ctx: CuratedContext, token: string, url: string): Promise<string> {
  const response = await gfetch(ctx, token, url);
  if (!response.ok) throw new Error(`Google answered ${response.status}: ${(await response.text()).slice(0, 400)}`);
  return response.text();
}

/** An upstream 400 error with Google's message. */
async function googleError(response: Response): Promise<Error> {
  let message = `Google answered ${response.status}`;
  try {
    const body = await response.json();
    if (body?.error?.message) message = `${message}: ${body.error.message}`;
  } catch {
    /* keep the status-only message */
  }
  return new Error(message);
}

/** GET documents/{id} with tabs + inline suggestions. */
async function getDocument(ctx: CuratedContext, token: string, id: string, includeComments = false): Promise<any> {
  return gjson(ctx, token, `${docs}/${encodeURIComponent(id)}?includeTabsContent=true&suggestionsViewMode=SUGGESTIONS_INLINE${includeComments ? "&commentsViewMode=COMMENTS_VIEW_MODE_INCLUDED" : ""}`);
}

/** Resolves the account a call addresses: named by email, or the only linked one. */
async function resolve(accounts: CuratedAccounts, ctx: CuratedContext, account: string | undefined): Promise<Resolved> {
  if (accounts.length === 0) throw new Error("No Google account is linked to this app. Connect one first.");
  if (account === undefined) {
    if (accounts.length > 1) throw new Error("Several Google accounts are linked; pass account as one of their addresses.");
    return { account: accounts[0]!, email: "" };
  }
  const wanted = account.trim().toLowerCase();
  const match = accounts.find((a) => a.id === account);
  if (match) return { account: match, email: "" };
  // Email addressing: look each account's address up via Drive about (cheap, cacheable by host).
  for (const a of accounts) {
    try {
      const about = await gjson(ctx, a.fields.access_token, `${drive}/about?fields=user(emailAddress)`);
      const email = about?.user?.emailAddress ?? "";
      if (email.toLowerCase() === wanted) return { account: a, email };
    } catch {
      /* try the next account */
    }
  }
  throw new Error(`No linked Google account matches ${account}.`);
}

// ---- Suggestion helpers ----

/** Builds writeControl; SUGGEST is the default per owner decision. */
const writeControl = (mode: "EDIT" | "SUGGEST" | undefined, requiredRevisionId: string | undefined, targetRevisionId: string | undefined) => ({
  ...(mode === undefined || mode === "SUGGEST" ? { writeMode: "SUGGEST" } : {}),
  ...(requiredRevisionId ? { requiredRevisionId } : {}),
  ...(targetRevisionId ? { targetRevisionId } : {}),
});

/** Throws when comment/suggestion persistence partially failed (2026 GA caveat). */
function checkCommentUpdateState(result: any): void {
  const state = result?.commentUpdateState;
  if (state === "ALL_FAILED_UNKNOWN_REASON") {
    throw new Error("Google applied the document edit but failed to save the comment/suggestion metadata (commentUpdateState=ALL_FAILED_UNKNOWN_REASON). Re-read the document and verify before retrying.");
  }
}

/** Sorts mutation requests so index-shifting ones apply descending (Docs invariant). */
// (compileMarkdown already returns sorted inserts; deleteContentRange also mutates indices.)

// ---- The curated tools ----

export async function curated(accounts: CuratedAccounts, ctx: CuratedContext) {
  // Shared per-call helpers with a resolved account's token.
  const withAccount = async (account: string | undefined) => resolve(accounts, ctx, account);

  const search = query(
    {
      description:
        "Search Google Drive for documents (Google Docs only), newest first: plain words match names and contents; Drive query syntax passes through. Returns fileId (usable as documentId), name, folder, modified time, owner, link.",
      approval: never(),
      input: object({
        query: string().optional(),
        account: accountEmail,
        max: number().optional(),
        folderId: string().optional(),
      }),
    },
    async (_c, { query: q, account, max, folderId }) => {
      const target = await withAccount(account);
      const clauses = ["trashed = false", "mimeType = 'application/vnd.google-apps.document'"];
      const trimmed = q?.trim();
      if (trimmed) {
        const raw = /\b(contains|in parents|in owners|mimeType|modifiedTime|sharedWithMe|starred)\b|[=<>]/.test(trimmed);
        const quote = (text: string) => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
        clauses.push(raw ? `(${trimmed})` : `(name contains ${quote(trimmed)} or fullText contains ${quote(trimmed)})`);
      }
      if (folderId) clauses.push(`'${folderId}' in parents`);
      const params = new URLSearchParams({
        q: clauses.join(" and "),
        pageSize: String(Math.min(Math.max(max ?? 20, 1), 100)),
        orderBy: trimmed && !/^\s*$/.test(trimmed) && trimmed.includes("fullText") ? "" : "modifiedTime desc",
        fields: "files(id,name,mimeType,modifiedTime,webViewLink,owners(emailAddress),parents)",
        corpora: "allDrives",
        includeItemsFromAllDrives: "true",
        supportsAllDrives: "true",
      });
      if (!trimmed || !trimmed.includes("fullText")) params.delete("orderBy");
      else params.delete("orderBy");
      if (params.get("orderBy") === "") params.delete("orderBy");
      const body = await gjson(ctx, target.account.fields.access_token, `${drive}/files?${params}`);
      return {
        files: (body?.files ?? []).map((f: any) => ({
          fileId: f.id,
          documentId: f.id,
          name: f.name,
          modified: f.modifiedTime,
          owner: f.owners?.[0]?.emailAddress,
          link: f.webViewLink,
          parents: f.parents,
        })),
      };
    },
  );

  const read = query(
    {
      description:
        "Read a Google Doc as Markdown via Drive export (fast, clean prose; no indices). For edit-safe indexed reads use readIndexed. Long docs cut at maxCharacters (default 100000).",
      approval: never(),
      input: object({ account: accountEmail, fileId: documentId, maxCharacters: number().optional() }),
    },
    async (_c, { account, fileId, maxCharacters }) => {
      const target = await withAccount(account);
      const id = encodeURIComponent(fileId);
      let text: string;
      try {
        text = await gtext(ctx, target.account.fields.access_token, `${drive}/files/${id}/export?mimeType=text/markdown`);
      } catch {
        text = await gtext(ctx, target.account.fields.access_token, `${drive}/files/${id}/export?mimeType=text/plain`);
      }
      const max = maxCharacters ?? 100_000;
      return { fileId, truncated: text.length > max, text: text.slice(0, max) };
    },
  );

  const readIndexed = query(
    {
      description:
        "Read a Google Doc as indexed Markdown: every block (paragraph, table, heading) is prefixed with its UTF-16 span [start..end) for surgical batchUpdate edits, plus revisionId and the tab tree. suggestionsViewMode=SUGGESTIONS_INLINE. Default tab is the first; pass tabId for others.",
      approval: never(),
      input: object({
        account: accountEmail,
        documentId,
        tabId: string().optional(),
        maxCharacters: number().optional(),
      }),
    },
    async (_c, { account, documentId: id, tabId, maxCharacters }) => {
      const target = await withAccount(account);
      const doc = await getDocument(ctx, target.account.fields.access_token, id);
      const tabs = flattenTabs(doc?.tabs ?? []);
      const chosen = tabId ? tabs.find((t) => t.tabId === tabId) : tabs[0];
      if (!chosen) throw new Error(`Tab ${tabId ?? "(first)"} not found. Tabs: ${tabs.map((t) => t.tabId).join(", ")}`);
      const tab = doc?.tabs?.find((raw: any) => raw.tabProperties?.tabId === chosen.tabId);
      const blocks = bodyBlocks(tab?.documentTab?.body?.content ?? []);
      let markdown = tabMarkdown(blocks);
      const max = maxCharacters ?? 100_000;
      const truncated = markdown.length > max;
      if (truncated) markdown = markdown.slice(0, max);
      return {
        documentId: id,
        title: doc?.title ?? "",
        revisionId: doc?.revisionId ?? null,
        suggestionsViewMode: doc?.suggestionsViewMode ?? "SUGGESTIONS_INLINE",
        tab: chosen,
        tabs,
        truncated,
        markdown,
      };
    },
  );

  const outline = query(
    {
      description:
        "Get a doc's outline: tab tree, headings with their UTF-16 ranges, named ranges. Cheap on huge documents; use before readIndexed to plan a section edit.",
      approval: never(),
      input: object({ account: accountEmail, documentId }),
    },
    async (_c, { account, documentId: id }) => {
      const target = await withAccount(account);
      const doc = await getDocument(ctx, target.account.fields.access_token, id);
      const tabs = flattenTabs(doc?.tabs ?? []);
      const headings = tabs.flatMap((info) => {
        const tab = (doc?.tabs ?? []).find((raw: any) => raw.tabProperties?.tabId === info.tabId);
        return outlineFromBlocks(bodyBlocks(tab?.documentTab?.body?.content ?? []), info);
      });
      const namedRanges: { name: string; ranges: { start: number; end: number; tabId?: string }[] }[] = [];
      for (const info of tabs) {
        const tab = (doc?.tabs ?? []).find((raw: any) => raw.tabProperties?.tabId === info.tabId);
        const ranges = tab?.documentTab?.namedRanges ?? {};
        for (const [name, group] of Object.entries<any>(ranges)) {
          namedRanges.push({
            name,
            ranges: (group?.namedRanges ?? []).flatMap((r: any) =>
              (r?.ranges ?? []).map((range: any) => ({ start: range.startIndex, end: range.endIndex, tabId: info.tabId })),
            ),
          });
        }
      }
      return { documentId: id, title: doc?.title ?? "", revisionId: doc?.revisionId ?? null, tabs, headings, namedRanges };
    },
  );

  const createFromMarkdown = mutation(
    {
      description:
        "Create a new Google Doc from Markdown (headings, lists, tables, bold/italic/code, links) via Drive's native import, optionally inside a folder. Returns fileId (usable as documentId), title, link.",
      approval: never(),
      input: object({
        account: accountEmail,
        title: string({ minLength: 1 }),
        markdown: string({ minLength: 1 }),
        folderId: string().optional(),
      }),
    },
    async (_c, { account, title, markdown, folderId }) => {
      const target = await withAccount(account);
      const metadata: Record<string, unknown> = { name: title, mimeType: "application/vnd.google-apps.document" };
      if (folderId) metadata.parents = [folderId];
      // Multipart upload: metadata part + content part, both small.
      const boundary = `exec-${Math.random().toString(36).slice(2)}`;
      const body =
        `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\ncontent-type: text/markdown\r\n\r\n${markdown}\r\n--${boundary}--`;
      const response = await ctx.fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true`, {
        method: "POST",
        signal: ctx.signal,
        headers: {
          Authorization: `Bearer ${target.account.fields.access_token}`,
          "content-type": `multipart/related; boundary=${boundary}`,
        },
        body,
      });
      if (!response.ok) throw await googleError(response);
      const file = await response.json();
      return { fileId: file.id, documentId: file.id, title: file.name, link: file.webViewLink };
    },
  );

  const replaceSection = mutation(
    {
      description:
        "Surgically replace a section of a doc: resolves the heading (by exact or prefix-matched text, or explicit range), deletes the old range and inserts the replacement (text or Markdown) in ONE atomic batchUpdate. Default mode SUGGEST proposes a tracked suggestion; pass mode EDIT to apply directly. requiredRevisionId, if given, makes the write fail on concurrent edits. Note: while a SUGGEST-mode replacement of a section is still pending, its heading appears twice in the inline view (original + suggested), so a second replaceSection anchored to the same heading is ambiguous and refused; accept or reject the suggestion first, or anchor to different text.",
      approval: ({ toolInput }) => (toolInput.mode === "EDIT" ? "user-approval" : "approved"),
      input: object({
        account: accountEmail,
        documentId,
        tabId: string().optional(),
        heading: string({ description: "Heading text to anchor the section (exact or unique prefix match)." }),
        markdown: string({ description: "The replacement content (Markdown subset)." }),
        mode: modeInput,
        requiredRevisionId: revisionInput,
        includeHeading: boolean({ description: "Replace the heading line too (default false: heading stays)." }).default(false),
      }),
    },
    async (_c, input) => {
      const target = await withAccount(input.account);
      const doc = await getDocument(ctx, target.account.fields.access_token, input.documentId);
      const tabs = flattenTabs(doc?.tabs ?? []);
      const info = input.tabId ? tabs.find((t) => t.tabId === input.tabId) : tabs[0];
      if (!info) throw new Error(`Tab ${input.tabId ?? "(first)"} not found.`);
      const rawTab = (doc?.tabs ?? []).find((t: any) => t.tabProperties?.tabId === info.tabId);
      const blocks = bodyBlocks(rawTab?.documentTab?.body?.content ?? []);
      // Find the heading block.
      const headings = blocks.filter(
        (b) => b.kind === "paragraph" && (b as any).level && (b as any).text.trim().toLowerCase().startsWith(input.heading.trim().toLowerCase()),
      );
      if (headings.length === 0) throw new Error(`No heading matches "${input.heading}".`);
      if (headings.length > 1) {
        const exact = headings.filter((b) => (b as any).text.trim().toLowerCase() === input.heading.trim().toLowerCase());
        if (exact.length !== 1) throw new Error(`Heading "${input.heading}" matches ${headings.length} sections; pass a longer, unique prefix.`);
        headings.length = 0;
        headings.push(...exact);
      }
      const headingBlock = headings[0]!;
      const level = (headingBlock as any).level as number;
      // Section end: the next heading of level <= this one, or the end of the tab body.
      const idx = blocks.indexOf(headingBlock);
      let end = rawTab?.documentTab?.body?.content?.at(-1)?.endIndex ?? headingBlock.end;
      for (let j = idx + 1; j < blocks.length; j++) {
        const b = blocks[j]!;
        if (b.kind === "paragraph" && (b as any).level && (b as any).level <= level) {
          end = b.start;
          break;
        }
      }
      // Never delete the final trailing \n of the body.
      const bodyEnd = rawTab?.documentTab?.body?.content?.at(-1)?.endIndex ?? end;
      const deleteEnd = Math.min(end, bodyEnd - 1);
      const deleteStart = input.includeHeading ? headingBlock.start : headingBlock.end;
      const tab = info.tabId;
      const compiled = compileMarkdown(input.markdown, deleteStart, tab);
      const requests: unknown[] = [
        { deleteContentRange: { range: { startIndex: deleteStart, endIndex: deleteEnd, ...(tab ? { tabId: tab } : {}) } } },
        ...compiled.requests,
      ];
      const response = await gfetch(ctx, target.account.fields.access_token, `${docs}/${encodeURIComponent(input.documentId)}:batchUpdate`, {
        method: "POST",
        body: {
          requests,
          writeControl: writeControl(input.mode as "EDIT" | "SUGGEST" | undefined, input.requiredRevisionId, undefined),
        },
      });
      if (!response.ok) throw await googleError(response);
      const result = await response.json();
      checkCommentUpdateState(result);
      return {
        documentId: input.documentId,
        replacedRange: { start: deleteStart, end: deleteEnd, tabId: tab },
        mode: input.mode ?? "SUGGEST",
        suggestionIds: result?.suggestionResponses?.flatMap((r: any) => r?.createdSuggestionIds ?? []) ?? [],
        writeControl: result?.writeControl ?? null,
      };
    },
    // Suggestions are reversible; direct EDIT of a section is standard-approval.
  );

  const appendMarkdown = mutation(
    {
      description:
        "Append a Markdown block (headings, paragraphs, bold/italic/strike/code, links, bullet/checkbox lists) at the end of a doc's tab. Default mode SUGGEST proposes a tracked suggestion; mode EDIT applies directly.",
      approval: ({ toolInput }) => (toolInput.mode === "EDIT" ? "user-approval" : "approved"),
      input: object({
        account: accountEmail,
        documentId,
        tabId: string().optional(),
        markdown: string({ minLength: 1 }),
        mode: modeInput,
        requiredRevisionId: revisionInput,
      }),
    },
    async (_c, input) => {
      const target = await withAccount(input.account);
      const doc = await getDocument(ctx, target.account.fields.access_token, input.documentId);
      const tabs = flattenTabs(doc?.tabs ?? []);
      const info = input.tabId ? tabs.find((t) => t.tabId === input.tabId) : tabs[0];
      if (!info) throw new Error(`Tab ${input.tabId ?? "(first)"} not found.`);
      const rawTab = (doc?.tabs ?? []).find((t: any) => t.tabProperties?.tabId === info.tabId);
      const content = rawTab?.documentTab?.body?.content ?? [];
      // EndOfSegmentLocation inserts before the final \n; using explicit index avoids
      // ambiguity in empty docs: body ends at last element's endIndex - 1.
      const endIndex = (content.at(-1)?.endIndex ?? 1) - 1;
      const compiled = compileMarkdown(input.markdown, endIndex, info.tabId);
      const response = await gfetch(ctx, target.account.fields.access_token, `${docs}/${encodeURIComponent(input.documentId)}:batchUpdate`, {
        method: "POST",
        body: {
          requests: compiled.requests,
          writeControl: writeControl(input.mode as "EDIT" | "SUGGEST" | undefined, input.requiredRevisionId, undefined),
        },
      });
      if (!response.ok) throw await googleError(response);
      const result = await response.json();
      checkCommentUpdateState(result);
      return {
        documentId: input.documentId,
        insertedAt: endIndex,
        insertedLength: compiled.insertedLength,
        mode: input.mode ?? "SUGGEST",
        suggestionIds: result?.suggestionResponses?.flatMap((r: any) => r?.createdSuggestionIds ?? []) ?? [],
        writeControl: result?.writeControl ?? null,
      };
    },
  );

  const insertComment = mutation(
    {
      description:
        "Insert a native, text-anchored comment on a range of a doc (Docs API, visible in the Docs UI). Resolve ranges from readIndexed spans. Default mode SUGGEST applies comment+text as suggestions; comments alone are direct. Check returned commentUpdateState.",
      approval: always(),
      input: object({
        account: accountEmail,
        documentId,
        tabId: string().optional(),
        startIndex: number(),
        endIndex: number(),
        text: string({ minLength: 1 }),
        assigneeEmail: string().optional(),
      }),
    },
    async (_c, input) => {
      const target = await withAccount(input.account);
      const response = await gfetch(ctx, target.account.fields.access_token, `${docs}/${encodeURIComponent(input.documentId)}:batchUpdate`, {
        method: "POST",
        body: {
          requests: [
            {
              insertComment: {
                content: input.text,
                ...(input.assigneeEmail ? { assigneeEmailAddress: input.assigneeEmail } : {}),
                range: { startIndex: input.startIndex, endIndex: input.endIndex, ...(input.tabId ? { tabId: input.tabId } : {}) },
              },
            },
          ],
        },
      });
      if (!response.ok) throw await googleError(response);
      const result = await response.json();
      checkCommentUpdateState(result);
      const reply = result?.replies?.find((r: any) => r?.insertComment);
      return {
        documentId: input.documentId,
        commentUpdateState: result?.commentUpdateState ?? null,
        comment: reply?.insertComment ?? null,
        writeControl: result?.writeControl ?? null,
      };
    },
  );

  const addCommentReply = mutation(
    {
      description:
        "Reply to a comment thread (commentId from documents.get commentsViewMode=INCLUDED) or a suggestion thread, optionally resolving or reopening it.",
      approval: always(),
      input: object({
        account: accountEmail,
        documentId,
        commentId: string().optional(),
        suggestionId: string().optional(),
        text: string({ minLength: 1 }),
        action: string().optional(),
        assigneeEmail: string().optional(),
      }),
    },
    async (_c, input) => {
      const target = await withAccount(input.account);
      if ((input.commentId === undefined) === (input.suggestionId === undefined))
        throw new Error("Provide exactly one of commentId or suggestionId.");
      const post: Record<string, unknown> = { content: input.text };
      if (input.action) post.commentAction = input.action;
      if (input.assigneeEmail) post.assigneeEmail = input.assigneeEmail;
      const response = await gfetch(ctx, target.account.fields.access_token, `${docs}/${encodeURIComponent(input.documentId)}:batchUpdate`, {
        method: "POST",
        body: {
          requests: [
            {
              addCommentReply: {
                ...(input.commentId ? { commentId: input.commentId } : { suggestionId: input.suggestionId! }),
                post,
              },
            },
          ],
        },
      });
      if (!response.ok) throw await googleError(response);
      const result = await response.json();
      checkCommentUpdateState(result);
      const reply = result?.replies?.find((r: any) => r?.addCommentReply);
      return {
        documentId: input.documentId,
        commentUpdateState: result?.commentUpdateState ?? null,
        reply: reply?.addCommentReply ?? null,
      };
    },
  );

  const listComments = query(
    {
      description:
        "List a doc's comment threads with their anchored ranges (Docs API commentsViewMode=INCLUDED): status, quoted text, author, replies.",
      approval: never(),
      input: object({ account: accountEmail, documentId }),
    },
    async (_c, { account, documentId: id }) => {
      const target = await withAccount(account);
      const doc = await getDocument(ctx, target.account.fields.access_token, id, true);
      return {
        documentId: id,
        comments: doc?.comments ?? [],
      };
    },
  );

  const listSuggestions = query(
    {
      description: "List a doc's suggestion threads (status, summary, author, replies) with their IDs, for accept/reject decisions.",
      approval: never(),
      input: object({ account: accountEmail, documentId }),
    },
    async (_c, { account, documentId: id }) => {
      const target = await withAccount(account);
      // Document.suggestions is only populated when commentsViewMode=INCLUDED (Discovery
      // documents this coupling); suggestionsViewMode must stay SUGGESTIONS_INLINE with it.
      const doc = await getDocument(ctx, target.account.fields.access_token, id, true);
      return { documentId: id, suggestions: doc?.suggestions ?? [] };
    },
  );

  const acceptSuggestion = mutation(
    {
      description: "Accept a suggestion by ID (from listSuggestions or a SUGGEST-mode write's returned suggestionIds).",
      approval: always(),
      input: object({ account: accountEmail, documentId, suggestionId: string({ minLength: 1 }) }),
    },
    async (_c, { account, documentId: id, suggestionId }) => {
      const target = await withAccount(account);
      const response = await gfetch(ctx, target.account.fields.access_token, `${docs}/${encodeURIComponent(id)}:batchUpdate`, {
        method: "POST",
        body: { requests: [{ acceptSuggestion: { suggestionId } }] },
      });
      if (!response.ok) throw await googleError(response);
      const result = await response.json();
      checkCommentUpdateState(result);
      return { documentId: id, commentUpdateState: result?.commentUpdateState ?? null, writeControl: result?.writeControl ?? null };
    },
  );

  const rejectSuggestion = mutation(
    {
      description: "Reject a suggestion by ID (from listSuggestions).",
      approval: always(),
      input: object({ account: accountEmail, documentId, suggestionId: string({ minLength: 1 }) }),
    },
    async (_c, { account, documentId: id, suggestionId }) => {
      const target = await withAccount(account);
      const response = await gfetch(ctx, target.account.fields.access_token, `${docs}/${encodeURIComponent(id)}:batchUpdate`, {
        method: "POST",
        body: { requests: [{ rejectSuggestion: { suggestionId } }] },
      });
      if (!response.ok) throw await googleError(response);
      const result = await response.json();
      checkCommentUpdateState(result);
      return { documentId: id, commentUpdateState: result?.commentUpdateState ?? null };
    },
  );

  return {
    tools: {
      search,
      read,
      readIndexed,
      outline,
      createFromMarkdown,
      replaceSection,
      appendMarkdown,
      insertComment,
      addCommentReply,
      listComments,
      listSuggestions,
      acceptSuggestion,
      rejectSuggestion,
    },
  };
}

export const meta = {
  title: "Google Docs",
  description:
    "First-class Google Docs: search Drive for docs, read as clean or indexed Markdown, create from Markdown, replace sections and append, propose tracked suggestions and anchored comments — plus the raw Docs API under api.",
  instructions:
    "Read a doc with readIndexed (block spans are UTF-16 code units; the body starts at 1) before any batchUpdate. replaceSection and appendMarkdown default to SUGGEST mode (tracked suggestions); pass mode EDIT to apply directly. Suggestions and comments are visible in the Docs UI; use listSuggestions/listComments then acceptSuggestion/rejectSuggestion or addCommentReply to manage them. A pending SUGGEST-mode edit makes its content appear twice in readIndexed (original + suggestion), so resolve suggestions before anchoring another edit to the same text. createFromMarkdown builds a new formatted Doc in a Drive folder. The 17 raw Docs tools are under api (every tool takes accountId).",
};
