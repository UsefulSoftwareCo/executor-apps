// Shared types for the curated Docs tools layer.
export interface TabInfo {
  tabId: string;
  title: string;
  index: number;
  nestingLevel: number;
  parentTabId?: string;
}

export type Block =
  | {
      kind: "paragraph";
      start: number;
      end: number;
      level?: number;
      list?: { listId: string; nesting: number };
      align?: string;
      text: string;
    }
  | {
      kind: "table";
      start: number;
      end: number;
      dims: { rows: number; columns: number };
      rows: string[][];
    }
  | { kind: "sectionBreak"; start: number; end: number; text: string }
  | { kind: "toc"; start: number; end: number; text: string };

export interface IndexedTab {
  tab: TabInfo;
  blocks: Block[];
}

export interface OutlineHeading {
  tabId: string;
  tabTitle: string;
  level: number;
  start: number;
  end: number;
  text: string;
}

/** A linked Google account as the curated layer holds it. */
export interface CuratedAccount {
  readonly id: string;
  readonly fields: { readonly access_token: string };
}
