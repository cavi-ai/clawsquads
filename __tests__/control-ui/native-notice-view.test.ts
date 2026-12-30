import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlUiHost, ControlUiSelectPickerProps } from "openclaw/plugin-sdk/control-ui";
import { activate } from "../../src/control-ui/native/entry.js";
import { buildSquadNotice } from "../../src/workboard/notice-format.js";
import { mountSquadPanel } from "../../src/control-ui/native/squad-panel.js";
import { mountNoticeView, SQUAD_NOTICE_VIEW_ID, SQUAD_NOTICE_VIEW_VERSION } from "../../src/control-ui/native/notice-view.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("native Control UI notice view", () => {
  it("switches squads through the host picker and ignores stale selections after disposal", async () => {
    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    const choices = [{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }];
    const pickers: ControlUiSelectPickerProps[] = [];
    let active = 0;
    const host = {
      components: {
        mountSelectPicker(_container: HTMLElement, props: ControlUiSelectPickerProps) {
          active++;
          pickers.push(props);
          return { dispose() { active--; } };
        },
      },
      onEvent: () => () => {},
      connection: { canWrite: false, canGrant: false },
      request: async (_method: string, params: { squadId?: string }) => ({
        squads: choices,
        squad: { ...choices.find(s => s.id === (params.squadId ?? "alpha")), panelUrl: "/panel",
          members: [], ephemerals: [], workflows: [], live: { activeCards: [] } },
      }),
    } as unknown as ControlUiHost;
    const panel = mountSquadPanel(document.body, {
      host, signal: new AbortController().signal, presented: true, props: { sessionKey: "agent:lead:main" },
    });
    await vi.waitFor(() => expect(document.querySelector("h2")?.textContent).toBe("Alpha"));
    expect(pickers[0]?.options).toEqual([{ value: "alpha", label: "Alpha" }, { value: "beta", label: "Beta" }]);
    pickers[0]!.onSelect("beta");
    await vi.waitFor(() => expect(document.querySelector("h2")?.textContent).toBe("Beta"));
    expect(pickers[1]?.value).toBe("beta");
    expect(active).toBe(1);
    pickers[0]!.onSelect("beta");
    expect(document.querySelector("h2")?.textContent).toBe("Beta");
    panel.dispose();
    expect(active).toBe(0);
  });

  it("opens the producer's squad once, including on an already mounted session panel", async () => {
    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    const session = { agentId: "lead", sessionKey: "agent:lead:main" };
    const origin = { signal: new AbortController().signal, presented: true };
    const host = {
      ui: { openPanel: () => {} },
      onEvent: () => () => {},
      connection: { canWrite: false, canGrant: false },
      request: async (_method: string, params: { squadId?: string }) => {
        const id = params.squadId ?? "home";
        if (id === "removed" || id === "uninstalled") throw new Error("Unknown squad");
        return { squad: {
          id, name: id.toUpperCase(), panelUrl: "/panel?squad=" + id,
          members: [], workflows: [], ephemerals: [], pendingApprovals: [],
          live: { activeCards: [], cardsRunning: 0, cardsReview: 0, cardsBlocked: 0, cardsDone: 0, cardsQueued: 0 },
        }, squads: [] };
      },
    } as unknown as ControlUiHost;
    const notice = document.createElement("section");
    const panel = document.createElement("section");
    const open = (squadId: string, kind: "gate" | "proposal" = "gate") => {
      const payload = buildSquadNotice({
        kind, title: "Review", status: "Pending", tone: "info", squadId,
        body: "# Handoff\n\nInspect **all** results.\n\n- One\n- Two\n\n```text\nreport\n```",
      });
      expect(payload.noticeType).toBe(SQUAD_NOTICE_VIEW_ID);
      expect(payload.viewVersion).toBe(SQUAD_NOTICE_VIEW_VERSION);
      const view = mountNoticeView(notice, { ...origin, host, props: {
        ...session, messageId: "m", noticeType: payload.noticeType, data: payload.data,
      } }, host);
      expect(notice.querySelector("strong")?.textContent).toBe("all");
      notice.querySelector("button")!.click();
      view.dispose();
    };
    const title = () => panel.querySelector("h2")?.textContent;
    open("studio");
    const context = { ...origin, host, props: session };
    const first = mountSquadPanel(panel, context);
    await vi.waitFor(() => expect(title()).toBe("STUDIO"));
    open("operations");
    await vi.waitFor(() => expect(title()).toBe("OPERATIONS"));
    open("removed");
    await vi.waitFor(() => expect(panel.textContent).toContain("Unknown squad"));
    expect(title()).toBeUndefined();
    first.dispose();
    const next = mountSquadPanel(panel, context);
    await vi.waitFor(() => expect(title()).toBe("HOME"));
    next.dispose();
    open("uninstalled", "proposal");
    const proposed = mountSquadPanel(panel, context);
    await vi.waitFor(() => expect(title()).toBe("HOME"));
    proposed.dispose();
  });

  it("registers ClawSquads navigation, the Squad panel and squad-notice@1 during activate()", () => {
    const unregisterNavigation = vi.fn();
    const registerNavigation = vi.fn(() => unregisterNavigation);
    const registerPanel = vi.fn(() => () => {});
    const registerNoticeView = vi.fn(() => () => {});
    const host = {
      ui: {
        registerNavigation,
        registerPanel,
        registerAccessory: vi.fn(() => () => {}),
        registerWidget: vi.fn(() => () => {}),
        registerNoticeView,
      },
    } as unknown as ControlUiHost;

    const dispose = activate(host);
    expect(registerNavigation).toHaveBeenCalledExactlyOnceWith({
      id: "clawsquads", label: "ClawSquads", page: { id: "clawsquads" },
    });
    expect(registerPanel).toHaveBeenCalledExactlyOnceWith({
      id: "squad", label: "Squad", mount: expect.any(Function),
    });
    expect(registerNoticeView).toHaveBeenCalledWith(expect.objectContaining({
      id: SQUAD_NOTICE_VIEW_ID,
      version: SQUAD_NOTICE_VIEW_VERSION,
      mount: expect.any(Function),
    }));
    dispose();
    expect(unregisterNavigation).toHaveBeenCalledOnce();
  });

  it("mounts host avatar, renders structured table/list/inline formatting safely, opens squad panel, and disposes cleanly", () => {
    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    const disposeAvatar = vi.fn();
    const mountAgentAvatar = vi.fn(() => ({ update: vi.fn(), dispose: disposeAvatar }));
    const openPanel = vi.fn();
    const host = {
      components: { mountAgentAvatar },
      ui: { openPanel },
    } as unknown as ControlUiHost;

    const container = document.body;
    const controller = new AbortController();
    const view = mountNoticeView(
      container,
      {
        signal: controller.signal,
        presented: true,
        props: {
          agentId: "lead",
          sessionKey: "agent:lead:main",
          messageId: "m1",
          noticeType: SQUAD_NOTICE_VIEW_ID,
          data: {
            version: 1,
            kind: "card",
            tone: "danger",
            status: "Blocked",
            title: "Pipeline 20261229-s1",
            squadId: "jobs",
            squadName: "Jobs Crew",
            memberId: "lead",
            memberName: "Lead",
            cardId: "card-1",
            sections: [
              {
                blocks: [
                  { type: "paragraph", text: "Auth lost on `career-authenticated` — **2 roles** confirmed." },
                  {
                    type: "table",
                    headers: ["Company", "Role", "State"],
                    rows: [["Rise Technical", "Back End Developer", "confirmed"]],
                  },
                  { type: "list", ordered: false, items: ["Check `1Password` session", "Resume **pending** roles"] },
                ],
              },
            ],
          },
        },
      },
      host,
    );

    expect(mountAgentAvatar).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".cs-native-notice__badge--danger")?.textContent).toBe("Blocked");
    expect([...container.querySelectorAll("th")].map((n) => n.textContent)).toEqual(["Company", "Role", "State"]);
    expect([...container.querySelectorAll("td")].map((n) => n.textContent)).toEqual(["Rise Technical", "Back End Developer", "confirmed"]);
    expect([...container.querySelectorAll("code")].map((n) => n.textContent)).toEqual(["career-authenticated", "1Password"]);
    expect([...container.querySelectorAll("strong")].map((n) => n.textContent)).toEqual(["2 roles", "pending"]);

    container.querySelector("button")!.click();
    expect(openPanel).toHaveBeenCalledWith("squad", { agentId: "lead", sessionKey: "agent:lead:main" });

    view.update({
      signal: controller.signal,
      presented: true,
      props: {
        agentId: "lead",
        sessionKey: "agent:lead:main",
        messageId: "m1",
        noticeType: SQUAD_NOTICE_VIEW_ID,
        data: { version: 1, kind: "gate", tone: "success", status: "Approved", title: "Publish" },
      },
    });
    expect(disposeAvatar).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".cs-native-notice__badge--success")?.textContent).toBe("Approved");

    view.dispose();
    expect(container.children).toHaveLength(0);
  });
});
