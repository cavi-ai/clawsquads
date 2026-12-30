/** Shared wire contract for the gateway and the browser's native notice view. */
export const SQUAD_NOTICE_TYPE = "squad-notice";
export const SQUAD_NOTICE_VIEW_VERSION = 1;
export const NOTICE_TONES = ["info", "success", "warning", "danger", "neutral"] as const;
export type NoticeTone = typeof NOTICE_TONES[number];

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
  version: typeof SQUAD_NOTICE_VIEW_VERSION;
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
