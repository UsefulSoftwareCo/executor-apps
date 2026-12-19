// Serialization of Docs JSON into agent-readable forms: indexed Markdown with per-block
// UTF-16 spans, and a cheap outline. All indices are UTF-16 code units, half-open
// [start, end), relative to the tab body (segment "").
import type { Block, OutlineHeading, TabInfo } from "./types.js";

/** Flattens the tab tree depth-first. */
export function flattenTabs(tabs: any[]): TabInfo[] {
  const out: TabInfo[] = [];
  const walk = (list: any[], depth: number, parent: string | undefined) => {
    for (const tab of list) {
      const p = tab.tabProperties ?? {};
      const info: TabInfo = {
        tabId: p.tabId as string,
        title: p.title ?? "",
        index: p.index ?? 0,
        nestingLevel: p.nestingLevel ?? depth,
        ...(parent ? { parentTabId: parent } : {}),
      };
      out.push(info);
      walk(tab.childTabs ?? [], depth + 1, info.tabId);
    }
  };
  walk(tabs, 0, undefined);
  return out;
}

export function findTabInfo(tabs: TabInfo[], tabId: string): TabInfo | undefined {
  return tabs.find((t) => t.tabId === tabId);
}

/** True when the paragraph style names a heading. */
export function headingLevel(namedStyleType: string | undefined): number | undefined {
  const m = /^HEADING_(\d)$/.exec(namedStyleType ?? "");
  return m ? Number(m[1]) : undefined;
}

/** Markdown inline text for a text run, honoring bold/italic/strike/link.
 *  Whitespace-only runs carry no emphasis (stray bold on bare newlines is common
 *  in real docs and would render as literal ** noise), and the structural trailing
 *  \n stays outside the emphasis markers. */
function runMarkdown(textRun: any): { text: string; url?: string } {
  const content: string = textRun?.content ?? "";
  if (content === "") return { text: "" };
  const style = textRun?.textStyle ?? {};
  if (content.trim() === "") return { text: content };
  const trailing = content.endsWith("\n") ? "\n" : "";
  const body = trailing ? content.slice(0, -1) : content;
  let out = body.replaceAll("\v", "<br>");
  if (style.strikethrough) out = `~~${out}~~`;
  if (style.italic) out = `_${out}_`;
  if (style.bold) out = `**${out}**`;
  const url = style.link?.url;
  return { text: trailing ? `${out}${trailing}` : out, ...(url ? { url } : {}) };
}

/** Inline Markdown for a paragraph's elements; non-text elements get readable tokens.
 *  Consecutive runs with the same link URL merge into one [text](url) rendering. */
function inlineMarkdown(elements: any[]): string {
  const parts: string[] = [];
  let pendingLink: { text: string; url: string } | null = null;
  const flushLink = () => {
    if (pendingLink) {
      parts.push(`[${pendingLink.text}](${pendingLink.url})`);
      pendingLink = null;
    }
  };
  const pushRun = (run: { text: string; url?: string }) => {
    if (run.url && pendingLink && pendingLink.url === run.url) {
      pendingLink.text += run.text;
      return;
    }
    flushLink();
    if (run.url) pendingLink = { text: run.text, url: run.url };
    else parts.push(run.text);
  };
  for (const el of elements ?? []) {
    if (el.textRun) {
      pushRun(runMarkdown(el.textRun));
    } else if (el.inlineObjectElement) {
      const id = el.inlineObjectElement.inlineObjectId;
      parts.push(`![image:${id ?? "?"}]`);
    } else if (el.autoText) {
      parts.push(`{autoText:${el.autoText.type ?? ""}}`);
    } else if (el.pageBreak) {
      parts.push("{pageBreak}");
    } else if (el.columnBreak) {
      parts.push("{columnBreak}");
    } else if (el.footnoteReference) {
      parts.push(`[^${el.footnoteReference.footnoteId ?? "?"}]`);
    } else if (el.horizontalRule) {
      parts.push("{hr}");
    } else if (el.person) {
      parts.push(`@${el.person.personProperties?.name ?? el.person.personId ?? "person"}`);
    } else if (el.richLink) {
      const props = el.richLink.richLinkProperties ?? {};
      parts.push(`{chip:${props.title ?? props.url ?? el.richLink.richLinkId ?? "link"}}`);
    } else if (el.equation) {
      parts.push("{equation}");
    } else if (el.dateElement) {
      parts.push(`{date:${el.dateElement.dateString ?? ""}}`);
    } else if (el.dropdown) {
      const sel = el.dropdown.dropdownSelection?.value;
      parts.push(`{dropdown${sel ? `:${sel}` : ""}}`);
    }
  }
  flushLink();
  // A paragraph's final \n is structural, not content.
  return parts.join("").replace(/\n$/, "");
}

/** Walks a body's StructuralElement list into flat blocks with UTF-16 ranges. */
export function bodyBlocks(content: any[]): Block[] {
  const blocks: Block[] = [];
  const walk = (list: any[]) => {
    for (const element of list ?? []) {
      const start = element.startIndex ?? 0;
      const end = element.endIndex ?? 0;
      if (element.paragraph) {
        const p = element.paragraph;
        const style = p.paragraphStyle ?? {};
        const level = headingLevel(style.namedStyleType);
        const list = p.bullet
          ? { listId: p.bullet.listId as string, nesting: p.bullet.nestingLevel ?? 0 }
          : undefined;
        const text = inlineMarkdown(p.elements ?? []);
        blocks.push({
          kind: "paragraph",
          start,
          end,
          ...(level ? { level } : {}),
          ...(list ? { list } : {}),
          ...(style.alignment && style.alignment !== "START" ? { align: style.alignment } : {}),
          text,
        });
      } else if (element.table) {
        const t = element.table;
        const rows: string[][] = [];
        const dims = { rows: t.rows ?? 0, columns: t.columns ?? 0 };
        for (const row of t.tableRows ?? []) {
          const cells: string[] = [];
          for (const cell of row.tableCells ?? []) {
            const cellText = (cell.content ?? [])
              .map((el: any) => (el.paragraph ? inlineMarkdown(el.paragraph.elements ?? []) : ""))
              .join("<br>");
            cells.push(cellText.replace(/(?:<br>)+$/, ""));
          }
          rows.push(cells);
        }
        blocks.push({ kind: "table", start, end, dims, rows });
      } else if (element.sectionBreak) {
        blocks.push({ kind: "sectionBreak", start, end, text: "" });
      } else if (element.tableOfContents) {
        blocks.push({
          kind: "toc",
          start,
          end,
          text: (element.tableOfContents.content ?? [])
            .map((el: any) => (el.paragraph ? inlineMarkdown(el.paragraph.elements ?? []) : ""))
            .join("\n"),
        });
      }
    }
  };
  walk(content);
  return blocks;
}

const align = (a: string | undefined) =>
  a === "CENTER" ? " align=center" : a === "END" ? " align=right" : a === "JUSTIFIED" ? " align=justify" : "";

/** Renders one block as Markdown with its UTF-16 span marker comment. */
export function blockMarkdown(block: Block): string {
  const span = `[${block.start}..${block.end})`;
  switch (block.kind) {
    case "paragraph": {
      const b = block as Extract<Block, { kind: "paragraph" }>;
      let line: string;
      if (b.level) line = `${"#".repeat(b.level)} ${b.text}`;
      else if (b.list) {
        const indent = "  ".repeat(b.list.nesting);
        const glyph = b.text.startsWith("☐") ? "- [ ]" : b.text.startsWith("☑") ? "- [x]" : "-";
        const body = b.text.startsWith("☐") || b.text.startsWith("☑") ? b.text.slice(1) : b.text;
        line = `${indent}${glyph} ${body}`;
      } else line = b.text;
      return `<!--${span}${align(b.align)}-->${line}`;
    }
    case "table": {
      const t = block as Extract<Block, { kind: "table" }>;
      if (t.rows.length === 0) return `<!--${span} table ${t.dims.rows}x${t.dims.columns}-->`;
      const lines: string[] = [];
      const cell = (c: string) => c.replaceAll("|", "\\|").replaceAll("\n", "<br>");
      const head = t.rows[0]!.map(cell);
      lines.push(`| ${head.join(" | ")} |`);
      lines.push(`| ${head.map(() => "---").join(" | ")} |`);
      for (const row of t.rows.slice(1)) lines.push(`| ${row.map(cell).join(" | ")} |`);
      return `<!--${span} table ${t.dims.rows}x${t.dims.columns}-->\n${lines.join("\n")}`;
    }
    case "toc":
      return `<!--${span} tableOfContents-->\n${(block as Extract<Block, { kind: "toc" }>).text}`;
    case "sectionBreak":
      return `<!--${span} sectionBreak-->`;
  }
}

/** Full indexed-Markdown rendering of one tab's body. */
export function tabMarkdown(blocks: Block[]): string {
  return blocks.map(blockMarkdown).join("\n\n");
}

/** Headings only, for the outline tool. */
export function outlineFromBlocks(blocks: Block[], tab: TabInfo): OutlineHeading[] {
  const headings: OutlineHeading[] = [];
  for (const b of blocks) {
    if (b.kind === "paragraph") {
      const p = b as Extract<Block, { kind: "paragraph" }>;
      if (p.level) {
        headings.push({
          tabId: tab.tabId,
          tabTitle: tab.title,
          level: p.level,
          start: p.start,
          end: p.end,
          text: p.text,
        });
      }
    }
  }
  return headings;
}
