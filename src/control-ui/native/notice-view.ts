// Native Control UI notice view for ClawSquads chat notifications (`squad-notice@1`).
// Uses only DOM primitives and host-provided components; zero bare runtime imports or innerHTML.
import type { ControlUiComponentHandle, ControlUiHost, ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";
import { el } from "./dom.js";

export const SQUAD_NOTICE_VIEW_ID = "squad-notice";
export const SQUAD_NOTICE_VIEW_VERSION = 1;

type NoticeTone = "info" | "success" | "warning" | "danger" | "neutral";

type NoticeBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "code"; lang?: string; text: string };

type NoticeSection = {
  label?: string;
  blocks: NoticeBlock[];
};

type SquadNoticeData = {
  version?: number;
  kind?: string;
  tone?: NoticeTone;
  status?: string;
  title?: string;
  summary?: string;
  squadId?: string;
  squadName?: string;
  memberId?: string;
  memberName?: string;
  cardId?: string;
  sections?: NoticeSection[];
};

type NoticeProps = {
  agentId: string;
  sessionKey: string;
  messageId: string;
  noticeType: string;
  data: Record<string, unknown>;
};

const VALID_TONES = new Set<NoticeTone>(["info", "success", "warning", "danger", "neutral"]);

function appendInlineFormatted(parent: HTMLElement, text: string): void {
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*)/gu;
  let cursor = 0;
  for (const match of text.matchAll(tokenRe)) {
    const start = match.index ?? 0;
    if (start > cursor) parent.append(document.createTextNode(text.slice(cursor, start)));
    const token = match[0]!;
    if (token.startsWith("`") && token.endsWith("`") && token.length >= 2) {
      parent.append(el("code", "cs-native-notice__code-inline", token.slice(1, -1)));
    } else if (token.startsWith("**") && token.endsWith("**") && token.length >= 4) {
      parent.append(el("strong", undefined, token.slice(2, -2)));
    } else {
      parent.append(document.createTextNode(token));
    }
    cursor = start + token.length;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}

function renderBlock(block: NoticeBlock): HTMLElement {
  if (block.type === "heading") {
    return el("h5", "cs-native-notice__heading", block.text);
  }
  if (block.type === "paragraph") {
    const p = el("p", "cs-native-notice__para");
    appendInlineFormatted(p, block.text);
    return p;
  }
  if (block.type === "list") {
    const list = el(block.ordered ? "ol" : "ul", "cs-native-notice__list");
    for (const item of block.items) {
      const li = el("li");
      appendInlineFormatted(li, item);
      list.append(li);
    }
    return list;
  }
  if (block.type === "table") {
    const wrap = el("div", "cs-native-notice-table");
    const table = el("table");
    const thead = el("thead");
    const headRow = el("tr");
    for (const header of block.headers) headRow.append(el("th", undefined, header));
    thead.append(headRow);
    const tbody = el("tbody");
    for (const row of block.rows) {
      const tr = el("tr");
      for (const cell of row) {
        const td = el("td");
        appendInlineFormatted(td, cell);
        tr.append(td);
      }
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(table);
    return wrap;
  }
  const pre = el("pre", "cs-native-notice-code");
  pre.append(el("code", undefined, block.text));
  return pre;
}

function readNoticeData(raw: Record<string, unknown>): SquadNoticeData | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  return raw as SquadNoticeData;
}

export function mountNoticeView(
  container: HTMLElement,
  initialContext: ControlUiViewContext<NoticeProps>,
  host: ControlUiHost,
) {
  let handles: Array<ControlUiComponentHandle<never>> = [];
  let disposed = false;

  const disposeHandles = () => {
    for (const handle of handles) {
      try {
        handle.dispose();
      } catch {
        // Ignore already-disposed component handles.
      }
    }
    handles = [];
  };

  const render = (ctx: ControlUiViewContext<NoticeProps>) => {
    if (disposed) return;
    disposeHandles();
    const data = readNoticeData(ctx.props.data);
    const tone: NoticeTone = data?.tone && VALID_TONES.has(data.tone) ? data.tone : "neutral";
    const card = el("div", "cs-native-notice");

    if (data && (typeof data.title === "string" || typeof data.status === "string" || Array.isArray(data.sections))) {
      const header = el("div", "cs-native-notice__header");
      if (typeof data.memberId === "string" && data.memberId && typeof host.components?.mountAgentAvatar === "function") {
        const avatarSlot = el("div", "cs-native-notice__avatar");
        const handle = host.components.mountAgentAvatar(avatarSlot, {
          agentId: data.memberId,
          label: typeof data.memberName === "string" && data.memberName ? data.memberName : data.memberId,
        });
        handles.push(handle as ControlUiComponentHandle<never>);
        header.append(avatarSlot);
      }

      const heading = el("div", "cs-native-notice__title-wrap");
      if (typeof data.status === "string" && data.status) {
        heading.append(el("span", `cs-native-notice__badge cs-native-notice__badge--${tone}`, data.status));
      }
      if (typeof data.title === "string" && data.title) {
        heading.append(el("h4", "cs-native-notice__title", data.title));
      }
      header.append(heading);
      card.append(header);

      const metaParts = [
        typeof data.squadName === "string" ? data.squadName : data.squadId,
        typeof data.memberName === "string" ? data.memberName : data.memberId,
        typeof data.cardId === "string" ? `card ${data.cardId}` : undefined,
      ].filter((part): part is string => typeof part === "string" && part.length > 0);
      if (metaParts.length > 0) {
        card.append(el("div", "cs-native-notice__meta", metaParts.join(" · ")));
      }

      const sections = Array.isArray(data.sections) ? data.sections : [];
      if (sections.length > 0) {
        const body = el("div", "cs-native-notice__body");
        for (const section of sections) {
          if (typeof section.label === "string" && section.label) {
            body.append(el("div", "cs-native-notice__section-label", section.label));
          }
          if (Array.isArray(section.blocks)) {
            for (const block of section.blocks) body.append(renderBlock(block));
          }
        }
        card.append(body);
      } else if (typeof data.summary === "string" && data.summary) {
        card.append(el("p", "cs-native-notice__para", data.summary));
      }
    } else {
      const fallbackText = typeof data?.summary === "string"
        ? data.summary
        : typeof data?.title === "string"
          ? data.title
          : "Squad notification recorded.";
      card.append(el("p", "cs-native-notice__para", fallbackText));
    }

    const footer = el("div", "cs-native-notice__footer");
    const openBtn = el("button", "cs-native-btn cs-native-btn--ghost", "Open Squad");
    openBtn.type = "button";
    openBtn.addEventListener("click", () => {
      host.ui.openPanel("squad", { agentId: ctx.props.agentId, sessionKey: ctx.props.sessionKey });
    });
    footer.append(openBtn);
    card.append(footer);

    container.replaceChildren(card);
  };

  render(initialContext);
  return {
    update(nextCtx: ControlUiViewContext<NoticeProps>) {
      render(nextCtx);
    },
    dispose() {
      disposed = true;
      disposeHandles();
      container.replaceChildren();
    },
  };
}
