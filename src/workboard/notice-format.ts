import type { MessagePresentation, MessagePresentationBlock } from "openclaw/plugin-sdk/interactive-runtime";
import { summarizeBody } from "./card-outcome.js";

export const SQUAD_NOTICE_TYPE = "squad-notice";
export const SQUAD_NOTICE_VIEW_VERSION = 1;

export type NoticeTone = "info" | "success" | "warning" | "danger" | "neutral";

export type NoticeBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "code"; lang?: string; text: string };

export type NoticeSection = {
  label?: string;
  blocks: NoticeBlock[];
};

export type SquadNoticeData = {
  version: 1;
  kind: "card" | "gate" | "proposal" | "workflow";
  tone: NoticeTone;
  status: string;
  title: string;
  summary?: string;
  squadId?: string;
  squadName?: string;
  memberId?: string;
  memberName?: string;
  cardId?: string;
  sections?: NoticeSection[];
};

const MAX_TABLE_COLS = 8;
const MAX_TABLE_ROWS = 20;
const MAX_SUMMARY_LINE = 160;

const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim().replace(/^\|/u, "").replace(/\|$/u, "");
  return trimmed.split("|").map((cell) => cell.trim());
};

const isTableSeparator = (line: string, headerCols?: number): boolean => {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0 || !cells.every((cell) => /^:?-{2,}:?$/u.test(cell))) return false;
  return headerCols === undefined || cells.length === headerCols;
};

function normalizeTable(rawHeaders: string[], rawRows: string[][]): { headers: string[]; rows: string[][] } | undefined {
  const colCount = Math.min(Math.max(rawHeaders.length, 1), MAX_TABLE_COLS);
  const seen = new Map<string, number>();
  const headers: string[] = [];
  for (let i = 0; i < colCount; i += 1) {
    const base = rawHeaders[i]?.trim() || `Column ${i + 1}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    headers.push(count === 1 ? base : `${base} (${count})`);
  }
  const rows = rawRows.slice(0, MAX_TABLE_ROWS).map((row) => {
    const out: string[] = [];
    for (let i = 0; i < colCount; i += 1) out.push(row[i]?.trim() || "—");
    return out;
  });
  return rows.length > 0 ? { headers, rows } : undefined;
}

const matchOpeningFence = (trimmed: string): RegExpExecArray | null =>
  /^```([\w+-]*)(?:[^`]*)?$/u.exec(trimmed);

/** Parses Markdown text into structured blocks (headings, paragraphs, lists, pipe tables, code). */
export function parseNoticeBlocks(markdown: string): NoticeBlock[] {
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: NoticeBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    const fence = matchOpeningFence(trimmed);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/u.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", ...(fence[1] ? { lang: fence[1] } : {}), text: codeLines.join("\n") });
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/u.exec(trimmed);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length as 1 | 2 | 3, text: heading[2]!.trim() });
      i += 1;
      continue;
    }
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!, splitTableRow(trimmed).length)) {
      const rawHeaders = splitTableRow(trimmed);
      const rawRows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
        rawRows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      const table = normalizeTable(rawHeaders, rawRows);
      if (table) blocks.push({ type: "table", ...table });
      continue;
    }
    const ul = /^[-*+]\s+(.+)$/u.exec(trimmed);
    const ol = /^\d+\.\s+(.+)$/u.exec(trimmed);
    if (ul || ol) {
      const ordered = Boolean(ol);
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const match = ordered ? /^\d+\.\s+(.+)$/u.exec(cur) : /^[-*+]\s+(.+)$/u.exec(cur);
        if (!match) break;
        items.push(match[1]!.trim());
        i += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!.trim();
      if (
        !cur ||
        (para.length > 0 && matchOpeningFence(cur) !== null) ||
        /^#{1,3}\s+/u.test(cur) ||
        /^[-*+]\s+/u.test(cur) ||
        /^\d+\.\s+/u.test(cur) ||
        (cur.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!, splitTableRow(cur).length))
      ) break;
      para.push(cur);
      i += 1;
    }
    if (para.length > 0) blocks.push({ type: "paragraph", text: para.join(" ") });
  }
  return blocks;
}

function blockToText(block: NoticeBlock): string {
  switch (block.type) {
    case "heading":
      return `${"#".repeat(Math.min(block.level + 2, 6))} ${block.text}`;
    case "paragraph":
      return block.text;
    case "list":
      return block.items.map((item, idx) => (block.ordered ? `${idx + 1}. ${item}` : `- ${item}`)).join("\n");
    case "code":
      return `\`\`\`${block.lang ?? ""}\n${block.text}\n\`\`\``;
    default:
      return "";
  }
}

export function buildNoticePresentation(data: SquadNoticeData): MessagePresentation {
  const actor = data.memberName ?? data.squadName;
  const title = actor ? `${actor} · ${data.status} — ${data.title}` : `${data.status} · ${data.title}`;
  const blocks: MessagePresentationBlock[] = [];
  const meta = [data.squadName ?? data.squadId, data.memberName ?? data.memberId, data.cardId ? `card ${data.cardId}` : undefined]
    .filter(Boolean)
    .join(" · ");
  if (meta) blocks.push({ type: "context", text: meta });

  for (const section of data.sections ?? []) {
    if (section.label) blocks.push({ type: "context", text: section.label });
    const pendingText: string[] = [];
    const flushText = () => {
      const joined = pendingText.join("\n\n").trim();
      if (joined) blocks.push({ type: "text", text: joined });
      pendingText.length = 0;
    };
    for (const block of section.blocks) {
      if (block.type === "table") {
        flushText();
        blocks.push({
          type: "table",
          caption: (section.label || data.title).trim() || "Summary",
          headers: block.headers,
          rows: block.rows,
        });
      } else {
        const text = blockToText(block);
        if (text) pendingText.push(text);
      }
    }
    flushText();
  }

  return { title, tone: data.tone, blocks };
}

function clampLine(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= maxChars) return flat;
  return flat.slice(0, maxChars - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

export type BuildSquadNoticeInput = {
  kind: SquadNoticeData["kind"];
  tone: NoticeTone;
  status: string;
  title: string;
  squadId?: string;
  squadName?: string;
  memberId?: string;
  memberName?: string;
  cardId?: string;
  body?: string;
  update?: string;
  summary?: string;
};

export function buildSquadNotice(input: BuildSquadNoticeInput): {
  noticeType: string;
  viewVersion: number;
  text: string;
  data: SquadNoticeData;
  presentation: MessagePresentation;
} {
  const sections: NoticeSection[] = [];
  if (input.body?.trim()) {
    const blocks = parseNoticeBlocks(input.body);
    if (blocks.length > 0) sections.push({ blocks });
  }
  if (input.update?.trim()) {
    const blocks = parseNoticeBlocks(input.update);
    if (blocks.length > 0) sections.push({ label: "Latest update", blocks });
  }
  const summary = input.summary ?? summarizeBody(input.body ?? input.update, 110);
  const data: SquadNoticeData = {
    version: SQUAD_NOTICE_VIEW_VERSION,
    kind: input.kind,
    tone: input.tone,
    status: input.status,
    title: input.title,
    ...(summary ? { summary } : {}),
    ...(input.squadId ? { squadId: input.squadId } : {}),
    ...(input.squadName ? { squadName: input.squadName } : {}),
    ...(input.memberId ? { memberId: input.memberId } : {}),
    ...(input.memberName ? { memberName: input.memberName } : {}),
    ...(input.cardId ? { cardId: input.cardId } : {}),
    ...(sections.length > 0 ? { sections } : {}),
  };
  const owner = input.memberName ?? input.squadName;
  const head = owner ? `${owner} · ${input.status} — ${input.title}` : `${input.status} · ${input.title}`;
  const text = clampLine(summary && summary !== input.title ? `${head}: ${summary}` : head, MAX_SUMMARY_LINE);
  return {
    noticeType: SQUAD_NOTICE_TYPE,
    viewVersion: SQUAD_NOTICE_VIEW_VERSION,
    text,
    data,
    presentation: buildNoticePresentation(data),
  };
}
