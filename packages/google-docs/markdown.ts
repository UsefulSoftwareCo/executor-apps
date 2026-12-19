// A scoped Markdown subset compiled to Docs batchUpdate requests: headings, paragraphs,
// bold/italic/strikethrough/code, links, and bullet lists. Tables are NOT compiled here
// (Docs' table cell layout needs a re-read; use createFromMarkdown for full-fidelity
// creation or insertTable + a second pass).
//
// Compile model: all requests address the index space the caller computed its anchor in
// (the document as last read). insertText requests are emitted at pre-shifted absolute
// indices; the batch applies them in document order via ascending target computation
// (each insert's target accounts for the length of everything inserted before it).
// Style requests use the FINAL index space (after all inserts), which the compiler
// tracks as it walks. Because inserts land at increasing final positions, applying them
// in DESCENDING order in one batchUpdate is exactly correct: each insert's original-
// space target equals its final position when everything before it already inserted.
export interface CompiledRequest {
  [request: string]: unknown;
}

export interface CompiledMarkdown {
  /** All requests, ready for one batchUpdate (inserts already sorted descending). */
  requests: CompiledRequest[];
  /** UTF-16 code units of text the compiled content occupies in the final document. */
  insertedLength: number;
}

interface InlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  link?: string;
}

interface MdBlock {
  type: "heading" | "para" | "bullet";
  level?: number;
  nesting?: number;
  runs: InlineRun[];
  checkbox?: boolean;
}

const request = (name: string, body: unknown): CompiledRequest => ({ [name]: body });

// ---- Inline parsing ----

export function parseInline(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  let i = 0;
  let bold = false;
  let italic = false;
  let strike = false;
  const push = (text: string, extra: Partial<InlineRun> = {}) => {
    if (text === "") return;
    const last = runs[runs.length - 1];
    if (last && !last.link && !extra.link && last.bold === bold && last.italic === italic && last.strike === strike) {
      last.text += text;
    } else {
      runs.push({ text, bold, italic, strike, ...extra });
    }
  };
  while (i < text.length) {
    const rest = text.slice(i);
    if (rest.startsWith("`")) {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        runs.push({ text: text.slice(i + 1, end), bold, italic, strike });
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith("***")) {
      bold = !bold;
      italic = !italic;
      i += 3;
      continue;
    }
    if (rest.startsWith("**")) {
      bold = !bold;
      i += 2;
      continue;
    }
    if (rest.startsWith("~~")) {
      strike = !strike;
      i += 2;
      continue;
    }
    if (rest.startsWith("_") || rest.startsWith("*")) {
      italic = !italic;
      i += 1;
      continue;
    }
    const link = /^\[([^\]]*)\]\(([^)\s]+)\)/.exec(rest);
    if (link) {
      runs.push({ text: link[1]!, link: link[2]!, bold, italic, strike });
      i += link[0].length;
      continue;
    }
    const autolink = /^<(https?:\/\/[^>]+)>/.exec(rest);
    if (autolink) {
      runs.push({ text: autolink[1]!, link: autolink[1]!, bold, italic, strike });
      i += autolink[0].length;
      continue;
    }
    const bare = /^https?:\/\/[^\s)\]]+/.exec(rest);
    if (bare) {
      runs.push({ text: bare[0], link: bare[0], bold, italic, strike });
      i += bare[0].length;
      continue;
    }
    push(text[i]!);
    i += 1;
  }
  return runs.filter((r) => r.text !== "");
}

// ---- Block parsing ----

export function parseMarkdownBlocks(markdown: string): MdBlock[] {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const checkbox = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (checkbox) {
      blocks.push({
        type: "bullet",
        nesting: Math.floor(checkbox[1]!.length / 2),
        runs: parseInline(checkbox[3]!),
        checkbox: true,
      });
      i++;
      continue;
    }
    const bullet = /^(\s*)([-*+])\s+(.*)$/.exec(line);
    if (bullet) {
      blocks.push({
        type: "bullet",
        nesting: Math.floor(bullet[1]!.length / 2),
        runs: parseInline(bullet[3]!),
      });
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, runs: parseInline(heading[2]!) });
      i++;
      continue;
    }
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^(#{1,6})\s/.test(lines[i]!) &&
      !/^(\s*)([-*+])\s+/.test(lines[i]!) &&
      !lines[i]!.trim().startsWith("|")
    ) {
      buf.push(lines[i]!);
      i++;
    }
    if (buf.length === 0) {
      i++;
      continue;
    }
    blocks.push({ type: "para", runs: parseInline(buf.join(" ")) });
  }
  return blocks;
}

// ---- Compilation ----
//
// insertAt is the index (in the document as the caller last read it) where the first
// character of the new content must land. Docs applies a batch's requests IN ORDER,
// each seeing the result of the previous ones, so:
//   1. insertText requests go in document order (ascending), each at insertAt + the
//      UTF-16 length of everything inserted before it (cumulative offsets), which
//      lands each block exactly after the previously inserted ones;
//   2. style requests (updateParagraphStyle, updateTextStyle) come after all inserts
//      and use final indices (tabs for list nesting still present);
//   3. createParagraphBullets comes last, in descending document order (each strips
//      the leading tabs it consumed, shifting only content after it).
// After the whole batch the content occupies [insertAt, insertAt + insertedLength).

export function compileMarkdown(markdown: string, insertAt: number, tabId?: string): CompiledMarkdown {
  const blocks = parseMarkdownBlocks(markdown);
  const location = (index: number) => ({ index, ...(tabId ? { tabId } : {}) });
  const range = (start: number, end: number) => ({ startIndex: start, endIndex: end, ...(tabId ? { tabId } : {}) });

  const inserts: CompiledRequest[] = [];
  const styles: CompiledRequest[] = [];
  const bullets: { start: number; textEnd: number; tabs: number; checkbox: boolean }[] = [];

  // Pass 1: inserts in document order with cumulative offsets; tabs for nesting are
  // embedded in the inserted text (createParagraphBullets strips them later).
  let offset = 0;
  const blockSpans: { block: MdBlock; start: number; textLen: number; tabs: number }[] = [];
  for (const block of blocks) {
    const text = block.runs.map((r) => r.text).join("");
    const tabs = block.type === "bullet" ? "\t".repeat(block.nesting ?? 0) : "";
    const piece = `${tabs}${text}\n`;
    inserts.push(request("insertText", { text: piece, location: location(insertAt + offset) }));
    blockSpans.push({ block, start: insertAt + offset, textLen: text.length, tabs: tabs.length });
    offset += piece.length;
  }

  // Pass 2 (final space, tabs present): heading styles, run styles, bullet ranges.
  for (const { block, start, textLen, tabs } of blockSpans) {
    if (block.type === "heading") {
      styles.push(
        request("updateParagraphStyle", {
          range: range(start, start + textLen),
          paragraphStyle: { namedStyleType: `HEADING_${block.level}` },
          fields: "namedStyleType",
        }),
      );
    } else if (block.type === "bullet") {
      bullets.push({ start, textEnd: start + tabs + textLen, tabs, checkbox: Boolean(block.checkbox) });
    }
    let runStart = start + tabs;
    for (const run of block.runs) {
      const runLen = run.text.length;
      if (runLen > 0 && (run.bold || run.italic || run.strike || run.link)) {
        const fields: string[] = [];
        const textStyle: Record<string, unknown> = {};
        if (run.bold) {
          fields.push("bold");
          textStyle.bold = true;
        }
        if (run.italic) {
          fields.push("italic");
          textStyle.italic = true;
        }
        if (run.strike) {
          fields.push("strikethrough");
          textStyle.strikethrough = true;
        }
        if (run.link) {
          fields.push("link");
          textStyle.link = { url: run.link };
        }
        styles.push(
          request("updateTextStyle", {
            range: range(runStart, runStart + runLen),
            textStyle,
            fields: fields.join(","),
          }),
        );
      }
      runStart += runLen;
    }
  }

  // Pass 3: bullet requests last, descending (each strip shifts only content after it).
  const bulletRequests = bullets
    .sort((a, b) => b.start - a.start)
    .map((b) =>
      request("createParagraphBullets", {
        range: range(b.start, b.textEnd),
        bulletPreset: b.checkbox ? "BULLET_CHECKBOX" : "BULLET_DISC_CIRCLE_SQUARE",
      }),
    );

  return {
    requests: [...inserts, ...styles, ...bulletRequests],
    insertedLength: offset,
  };
}
