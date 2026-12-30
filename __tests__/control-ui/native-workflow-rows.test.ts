import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";

import { mountSquadPanel } from "../../src/control-ui/native/squad-panel.js";
import { workflowsSection } from "../../src/control-ui/native/workflows-section.js";
import type { SquadPayload } from "../../src/control-ui/native/payloads.js";

function createDom() {
  const { document } = parseHTML("<html><body></body></html>");
  vi.stubGlobal("document", document);
  return { container: document.body };
}

function findByText(root: Element, text: string): Element[] {
  return [...root.querySelectorAll("*")].filter((node) => node.textContent === text && node.children.length === 0);
}

function host(request: (method: string, params?: Record<string, unknown>) => Promise<unknown>): ControlUiHost {
  const noop = () => () => {};
  return {
    connection: { canWrite: true, canGrant: true },
    onEvent: noop,
    request: vi.fn(request),
    sessions: { normalizeKey: (key: string) => key, rows: [], create: vi.fn(), open: vi.fn() },
    ui: { registerNoticeView: noop, registerNavigation: noop, registerPanel: noop, registerAccessory: noop, registerWidget: noop, openPanel: vi.fn() },
  } as unknown as ControlUiHost;
}

function graded(id: string, name: string, score: number) {
  return {
    id, name, goal: "", project: null, stepCount: 1, waves: [["s1"]], hasApproval: false,
    latestGrade: { id: `g-${id}`, runNumber: 1, overallScore: score, auditorModel: "m", impartiality: "x", scoredAt: 1 },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("native workflows list", () => {
  it("keeps every rating form inside its own <li> through reorder and removal", () => {
    createDom();
    const view = { ctx: { host: host(async () => ({})) }, runSeq: 0, isCurrent: () => true };
    const squad = { id: "studio", workflows: [graded("a", "Alpha", 80), graded("b", "Beta", 70)] } as unknown as SquadPayload;
    const section = workflowsSection(view as never, squad, () => {});
    const list = section.element.querySelector("ul.cs-native-list")!;
    const shape = () => [...list.children].map((child) => [
      child.tagName,
      child.querySelector(".cs-native-member-name")?.textContent,
      child.querySelectorAll("form.cs-native-rate-form").length,
    ]);

    expect(shape()).toEqual([["LI", "Alpha", 1], ["LI", "Beta", 1]]);
    const betaForm = list.children[1]!.querySelector("form.cs-native-rate-form");

    section.update([graded("b", "Beta", 70), graded("a", "Alpha", 80), { ...graded("c", "Gamma", 0), latestGrade: undefined }] as never);
    expect(shape()).toEqual([["LI", "Beta", 1], ["LI", "Alpha", 1], ["LI", "Gamma", 0]]);
    expect(list.children[0]!.querySelector("form.cs-native-rate-form")).toBe(betaForm);

    section.update([graded("a", "Alpha", 80)] as never);
    expect(shape()).toEqual([["LI", "Alpha", 1]]);
    expect(list.querySelectorAll(":scope > div")).toHaveLength(0);
  });
});

describe("native approvals feedback", () => {
  it("keeps the error tone and alert role when an approved step fails to start, and clears them on a clean start", async () => {
    const { container } = createDom();
    const gate = (stepId: string, title: string) => ({
      workflowId: "reel", stepId, cardId: `card-${stepId}`, run: 1, revision: "rev", updatedAt: 1, title, agentId: "lead",
    });
    let pending = [gate("cut", "Publish reel")];
    const squad = () => ({
      id: "studio", name: "Studio", panelUrl: "/panel?squad=studio", members: [], ephemerals: [], workflows: [],
      pendingApprovals: pending,
      live: { cardsRunning: 0, cardsQueued: 0, cardsReview: 0, cardsBlocked: 0, cardsDone: 0, guardBlocked: 0 },
    });
    const replies: Record<string, unknown> = {
      cut: { ok: true, startFailures: [{ stepId: "cut", error: "Member is unavailable" }] },
      ship: { ok: true, started: ["ship"] },
    };
    const controller = new AbortController();
    mountSquadPanel(container, {
      host: host(async (method, params) => {
        if (method !== "clawsquads.workflow.approve") return { squad: squad(), squads: [] };
        const reply = replies[String(params?.stepId)];
        pending = [gate("ship", "Ship reel")];
        return reply;
      }),
      props: { agentId: "lead" },
      signal: controller.signal,
    } as unknown as Parameters<typeof mountSquadPanel>[1]);
    const approve = (title: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="Approve ${title}"]`);

    try {
      await vi.waitFor(() => expect(approve("Publish reel")).not.toBeNull());
      approve("Publish reel")!.click();
      await vi.waitFor(() => expect(findByText(container, "Approved Publish reel. cut: Member is unavailable")).toHaveLength(1));
      const failed = findByText(container, "Approved Publish reel. cut: Member is unavailable")[0]!;
      expect(failed.className).toBe("cs-native-status cs-native-status--error");
      expect(failed.getAttribute("role")).toBe("alert");
      expect(failed.hidden).toBe(false);

      await vi.waitFor(() => expect(approve("Ship reel")).not.toBeNull());
      approve("Ship reel")!.click();
      await vi.waitFor(() => expect(findByText(container, "Approved Ship reel. Started 1 step(s).")).toHaveLength(1));
      const started = findByText(container, "Approved Ship reel. Started 1 step(s).")[0]!;
      expect(started).toBe(failed);
      expect(started.className).toBe("cs-native-status");
      expect(started.getAttribute("role")).toBe("status");
    } finally {
      controller.abort();
    }
  });
});
