import { describe, expect, it, vi } from "vitest";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

function esc(value: string): string {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

function load(names: string[], ctx: Record<string, unknown>) {
  const body =
    names.map((n) => (PANEL_APP_SOURCE.includes("async function " + n + "(") ? "async " : "") + extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
    "\nreturn {" +
    names.map((n) => n + ": " + n).join(",") +
    "};";
  return new Function(...Object.keys(ctx), body)(...Object.values(ctx)) as Record<string, (...a: any[]) => any>;
}

describe("PANEL_APP_SOURCE invariants", () => {
  it("sends the gate button to approveWorkflowGate and the proposal button to approveWorkflowProposal", () => {
    expect(PANEL_APP_SOURCE.split('closest("[data-workflow-approve]")')).toHaveLength(2);
    expect(PANEL_APP_SOURCE).toMatch(
      /if \(wfappr\.hasAttribute\("data-wf-id"\) && wfappr\.hasAttribute\("data-wf-step"\)\) \{\s*approveWorkflowGate\(wfappr\);\s*\} else \{\s*approveWorkflowProposal\(\);\s*\}/,
    );
  });

  it("parses cleanly as JS", () => {
    expect(() => new Function(PANEL_APP_SOURCE)).not.toThrow();
  });
});

describe("proposalCardMarkup hackathon fields", () => {
  it("lets the operator repair a new member's missing identity rationale", () => {
    const coordinator = { id: "lead", name: "Lead", role: "Plan work", why: " " };
    const squad = { coordinator, specialists: [{ id: "existing", source: "host", role: "Review" }] };
    const view = load(["proposalEditorMarkup", "updateProposalDraftField"], {
      state: { propEdit: { squad } },
      esc,
      newSandboxField: () => "",
      modelRoutingFields: () => "",
      proposalExtrasMarkup: () => "",
      proposalHostModel: () => "",
      errorsMarkup: () => "",
    });
    expect(view.proposalEditorMarkup!({ id: "draft" }, squad, false)).toContain('data-pf="coord.why"');
    expect(view.proposalEditorMarkup!({ id: "draft" }, squad, false)).not.toContain('data-pf="spec.0.why"');
    view.updateProposalDraftField!("coord.why", "The team needs a standing coordinator.");
    expect(coordinator.why).toBe("The team needs a standing coordinator.");
  });

  it("restores the proposal’s network grants when switching back to OpenShell", () => {
    const policy = { presets: ["npm"] };
    const squad = { sandbox: { enabled: true, backend: "openshell", openshellPolicy: policy } };
    const state = { propEdit: { squad } };
    let preview = "";
    const f = load(["proposalExtrasMarkup"], { esc });
    const editor = load(["updateProposalDraftField"], { state, render: () => { preview = f.proposalExtrasMarkup!(squad); } });
    editor.updateProposalDraftField!("sandbox", "docker");
    expect(preview).not.toContain("npm");
    editor.updateProposalDraftField!("sandbox", "openshell");
    expect(squad.sandbox.openshellPolicy).toEqual(policy);
    expect(preview).toContain("npm");
  });
  it("renders modelWhy, OpenShell chip, tool-scoped ephemerals, and proposed workflows", () => {
    const f = load(
      ["proposalMemberLoadout", "proposalProfileMarkup", "proposalTileMarkup", "proposalExtrasMarkup", "proposalCardMarkup"],
      {
        esc,
        faceChip: () => '<span class="wface">x</span>',
        stockForRef: () => null,
        loadoutLabel: (lo: { mode: string; count: number }) => (lo.mode === "narrow" ? `${lo.count} tools` : "open"),
      },
    );
    const html = f.proposalCardMarkup!(
      {
        id: "prop-1",
        proposedBy: "main",
        goal: "Build audio studio squad",
        doctor: { errors: [], warnings: [] },
        squad: {
          id: "audio-crew",
          name: "Audio Crew",
          sandbox: { enabled: true, backend: "openshell" },
          coordinator: { id: "atlas", role: "coordinator", model: "mlx/qwen", modelWhy: "fast local planning", effort: "xhigh", persona: "Verify <target>.", why: "leads crew" },
          specialists: [],
          ephemerals: [
            { id: "ableton-track", purpose: "Track ops", model: "mlx/qwen", modelWhy: "low latency", effort: "max", thinking: "low", persona: "Keep headroom.", tools: { allow: ["ableton__track_*"] }, why: "split from 350-tool MCP" },
          ],
          workflows: [
            {
              id: "mix-check",
              name: "Mix check",
              steps: [
                { id: "plan", title: "Plan", runner: "atlas" },
                { id: "bounce", title: "Bounce", runner: "atlas", needs: ["plan"], approval: { prompt: "Approve?" } },
              ],
            },
          ],
        },
      },
      false,
      false,
    ) as string;
    expect(html).toContain("OpenShell sandbox");
    expect(html).toContain("<summary>Persona</summary>");
    expect(html).toContain("Verify &lt;target&gt;.");
    expect(html).toContain("Keep headroom.");
    expect(html).toContain("Thinking: xhigh");
    expect(html).toContain("Thinking: low");
    expect(html).toContain("Model: fast local planning");
    expect(html).toContain("Tool-scoped profiles (1)");
    expect(html).toContain("ableton-track");
    expect(html).toContain("split from 350-tool MCP");
    expect(html).toContain("Proposed workflows (1)");
    expect(html).toContain("Mix check");
    expect(html).toContain("Approval gate");
  });
});

describe("guardPoliciesMarkup", () => {
  it("renders escaped OpenShell YAML policies with copy button", () => {
    const f = load(["guardPoliciesMarkup"], {
      esc,
      SNAPSHOT: {
        openshellPolicies: [
          { memberId: "sage", tier: "specialist", networkMode: "none", yaml: 'name: "s-sage"\n# <script>x</script>' },
        ],
      },
    });
    const html = f.guardPoliciesMarkup!() as string;
    expect(html).toContain("Least-privilege OpenShell policies (1)");
    expect(html).toContain("sage");
    expect(html).toContain("Copy YAML");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>x</script>");
  });
});

describe("workflow preview and patterns", () => {
  it("renders Approval gate pill, Mermaid/YAML preview, and recommended pattern strip", () => {
    const f = load(["renderWorkflowStepsTable", "workflowStepDetailsMarkup", "renderWorkflowInspect", "renderWorkflowPatternsStrip"], {
      esc,
      displayNameOf: (id: string) => id,
      SNAPSHOT: {
        workflowPipelines: {
          wf1: { lobster: "name: wf1\nsteps: []", mermaid: "flowchart LR\n  a --> b" },
        },
        workflowPatterns: [
          { patternId: "clip-ingest-synthesize", name: "Clip, ingest, synthesize", score: 100, why: "Best for librarian squads" },
          { patternId: "wf1", name: "Already added", score: 100, why: "skip" },
        ],
      },
    });
    const table = f.renderWorkflowStepsTable!({
      steps: [{ id: "publish", title: "Publish", runner: "atlas", approval: { prompt: "Go?" } }],
    }) as string;
    expect(table).toContain("Approval gate");

    const inspect = f.renderWorkflowInspect!("wf1") as string;
    expect(inspect).toContain("Lobster YAML &amp; Mermaid graph");
    expect(inspect).toContain("Copy Mermaid");
    expect(inspect).toContain("Copy YAML");
    expect(inspect).toContain("flowchart LR");

    const strip = f.renderWorkflowPatternsStrip!([{ id: "wf1" }]) as string;
    expect(strip).toContain("Clip, ingest, synthesize");
    expect(strip).toContain("100% match");
    expect(strip).toContain('data-wf-use-pattern="clip-ingest-synthesize"');
    expect(strip).not.toContain("Already added");
  });
});

describe("renderRoiStrip", () => {
  it("renders local routing share, tool-scoped profile count, and isolated tool count from manifest.ephemerals", () => {
    const f = load(["renderRoiStrip"], {
      esc,
      SNAPSHOT: {
        manifest: {
          ephemerals: [
            { id: "a", tools: { allow: ["x__1", "x__2", "x__3"] } },
            { id: "b" },
          ],
        },
        ephemerals: [
          { id: "a", applied: { agentId: "s-eph-a" }, requiresProfileSupport: {} },
          { id: "b", applied: {}, requiresProfileSupport: {} },
        ],
      },
      state: {
        live: {
          ledger: {
            ok: true,
            data: {
              summary: {
                routing: { localRuns: 3, cloudRuns: 1, unknownRuns: 0, localSharePct: 75, localTokens: 300, cloudTokens: 100 },
              },
            },
          },
        },
      },
    });
    const html = f.renderRoiStrip!() as string;
    expect(html).toContain("Local &amp; tool efficiency");
    expect(html).toContain("75%");
    expect(html).toContain("3 local / 1 cloud");
    expect(html).toContain(">1</b>");
    expect(html).toContain("tool-scoped profile");
    expect(html).toContain("3 tools isolated");
  });
});

describe("workflow live status and interactive approval gates", () => {
  it("applies live status classes and renders approval gates disabled until prerequisites are done", () => {
    const workflow = {
      id: "media-wf",
      steps: [
        { id: "brief", title: "Brief", runner: "atlas" },
        { id: "cut", title: "Cut", runner: "brick", needs: ["brief"] },
        { id: "signoff", title: "Sign off", runner: "atlas", needs: ["cut"], approval: { prompt: "Approve final cut?" } },
        { id: "release", title: "Release", runner: "brick", needs: ["signoff"] },
      ],
    };
    const f = load(["workflowFindStep", "computeWaves", "workflowCardStatusMap", "workflowCardIdMap", "workflowGraphSvg", "renderWorkflowApprovalGates"], {
      esc,
      displayNameOf: (id: string) => id,
      findMember: () => null,
      faceMarkup: (m: { id: string }) => "F:" + m.id,
      SNAPSHOT: { squad: { id: "crew" }, ephemerals: [{ id: "scout" }], workflowRevisions: { "media-wf": "v1" } },
      state: { live: { cards: { ok: true, data: {
        list: [],
        workflowStatuses: { "clawsquads:crew:media-wf:brief": "done", "clawsquads:crew:media-wf:cut": "done" },
        workflowCardIds: { "clawsquads:crew:media-wf:brief": "card-brief", "clawsquads:crew:media-wf:cut": "card-cut" },
      } } } },
    });
    const layout = {
      nodes: [
        { id: "brief", x: 0, y: 0, w: 120, h: 60, titleLines: ["Brief"], runner: "atlas", runnerLabel: "atlas" },
        { id: "cut", x: 0, y: 80, w: 120, h: 60, titleLines: ["Cut"], runner: "brick", runnerLabel: "brick" },
        { id: "signoff", x: 0, y: 160, w: 120, h: 60, titleLines: ["Sign off"], runner: "atlas", runnerLabel: "atlas" },
      ],
      edges: [],
    };
    const svg = f.workflowGraphSvg!(layout, { brief: "done", cut: "running" }, workflow, f.workflowCardIdMap!(workflow)) as string;
    expect(svg).toContain('class="node wf-done wf-click"');
    expect(svg).toContain('data-card="card-brief"');
    expect(svg).toContain('<span class="wf-face">F:atlas</span>');
    expect(svg).toContain('class="badge">atlas</text><text x="108" y="48" class="badge wf-st" text-anchor="end">done</text>');
    expect(svg).toContain('class="node wf-running wf-click"');
    expect(svg).toContain('data-card="card-cut"');
    expect(svg).toContain('class="badge">brick</text><text x="108" y="128" class="badge wf-st" text-anchor="end">running</text>');
    expect(svg).toContain('class="node wf-gate wf-click"');
    expect(svg).toContain('data-wf-edit-step="media-wf:signoff"');
    expect(svg).toContain('class="badge wf-st" text-anchor="end">approval</text>');
    expect(svg).toContain('class="nm"');
    expect(svg).not.toContain('fill="#f4f1ff"');

    const waitingHtml = f.renderWorkflowApprovalGates!(workflow, { busy: false }, { brief: "done", cut: "running" }) as string;
    expect(waitingHtml).toContain("Approve final cut?");
    expect(waitingHtml).toContain("Waiting for prerequisites to finish.");
    expect(waitingHtml).toContain("disabled");

    const readyHtml = f.renderWorkflowApprovalGates!(workflow, { busy: false }, f.workflowCardStatusMap!(workflow)) as string;
    expect(readyHtml).toContain('data-workflow-approve="1"');
    expect(readyHtml).toContain('data-wf-id="media-wf"');
    expect(readyHtml).toContain('data-wf-step="signoff"');
    expect(readyHtml).toContain('data-wf-run="1" data-wf-revision="v1"');
    expect(readyHtml).not.toContain("disabled");

    const record = (decision: string, via: string) => {
      const gates = load(["workflowFindStep", "computeWaves", "renderWorkflowApprovalGates"], {
        esc,
        displayNameOf: (id: string) => "name-" + id,
        SNAPSHOT: { squad: { id: "crew" }, ephemerals: [], workflowRevisions: { "media-wf": "v1" } },
        state: { live: { cards: { ok: true, data: {
          workflowRuns: { "media-wf": 3 },
          workflowApprovals: { "clawsquads:crew:media-wf:signoff": { decision, via, requestedBy: "brick", at: Date.now() } },
        } } } },
      });
      return gates.renderWorkflowApprovalGates!(workflow, { busy: false }, { brief: "done", cut: "done" }) as string;
    };
    const approvedHtml = record("approved", "tab");
    expect(approvedHtml).toContain("Approved in the tab");
    expect(approvedHtml).toContain("asked by name-brick");
    expect(approvedHtml).toContain("Run 3");
    expect(approvedHtml).not.toContain("data-workflow-approve");
    expect(record("approved", "prompt")).toContain("Approved at the prompt");
    const deniedHtml = record("denied", "prompt");
    expect(deniedHtml).toContain("Denied at the prompt");
    expect(deniedHtml).toContain('data-workflow-approve="1"');

    const firstGate = {
      id: "media-wf",
      steps: [{ id: "signoff", title: "Sign off", runner: "atlas", approval: { prompt: "Approve final cut?" } }],
    };
    const rendered = (result: { run: number } | null) => {
      const gates = load(["workflowFindStep", "computeWaves", "renderWorkflowApprovalGates"], {
        esc,
        displayNameOf: (id: string) => id,
        SNAPSHOT: { squad: { id: "crew" }, ephemerals: [], workflowRevisions: { "media-wf": "v1" } },
        state: { live: { cards: { ok: true, data: {
          workflowRuns: { "media-wf": 1 },
          workflowApprovals: { "clawsquads:crew:media-wf:signoff": { decision: "approved", via: "tab", at: Date.now() } },
        } } } },
      });
      return gates.renderWorkflowApprovalGates!(firstGate, { busy: false, result }, { signoff: "done" }) as string;
    };
    const carded = rendered({ run: 1 });
    expect(carded).toContain("Approved in the tab");
    expect(carded).toContain('<span class="chip lo">done</span>');
    expect(carded).toContain("Run 1");
    expect(carded).not.toContain("<button");
    const nextRun = rendered({ run: 2 });
    expect(nextRun).toContain('data-workflow-approve="1"');
    expect(nextRun).toContain("Run 2");
    expect(nextRun).not.toContain("disabled");
    expect(nextRun).not.toContain("Approved in the tab");

    const withManualNeed = { ...workflow, steps: workflow.steps.map((step) => step.id === "cut" ? { ...step, runner: "scout" } : step) };
    const manualHtml = f.renderWorkflowApprovalGates!(withManualNeed, { busy: false }, { brief: "done" }) as string;
    expect(manualHtml).toContain("cut: manual");
    expect(manualHtml).toContain("has an ephemeral runner");
    expect(manualHtml).toContain("disabled");
  });

  it("renders the bound Workboard approval alongside a newer Direct result", () => {
    const workflow = {
      id: "release",
      steps: [{ id: "sign", title: "Sign off", runner: "atlas", approval: { prompt: "Sign off?" } }],
    };
    const f = load(["workflowFindStep", "computeWaves", "renderWorkflowApprovalGates"], {
      esc,
      displayNameOf: (id: string) => id,
      SNAPSHOT: { squad: { id: "crew" }, ephemerals: [], workflowRevisions: { release: "v1" } },
      state: { live: {
        directApprovals: [{ workflowId: "release", stepId: "sign", run: 2 }],
        cards: { ok: true, data: {
          workflowRuns: { release: 1 },
          workflowCardIds: { "clawsquads:crew:release:sign": "card-sign" },
          pendingApprovals: [{ workflowId: "release", run: 1, revision: "v1", cardId: "card-sign", updatedAt: 100 }],
        } },
      } },
    });
    const html = f.renderWorkflowApprovalGates!(workflow, {
      busy: false, result: { engine: "direct", run: 2, status: "needs_approval" },
    }, { sign: "awaiting-approval" }) as string;
    expect(html).toContain('data-wf-run="1" data-wf-revision="v1" data-wf-card="card-sign" data-wf-updated="100"');
    expect(html).not.toContain("disabled");
  });

  it("routes data-workflow-approve click to approveWorkflowGate when data-wf-id/data-wf-step are present", () => {
    const start = PANEL_APP_SOURCE.indexOf('var wfappr = ev.target.closest("[data-workflow-approve]");');
    expect(start).toBeGreaterThan(-1);
    const block = PANEL_APP_SOURCE.slice(start, start + 360);
    expect(block).toContain('wfappr.hasAttribute("data-wf-id")');
    expect(block).toContain("approveWorkflowGate(wfappr)");
    expect(block).toContain("approveWorkflowProposal()");
    // Ensure the old unreachable duplicate block is gone
    expect(PANEL_APP_SOURCE.indexOf('var wfapp = ev.target.closest("[data-workflow-approve]");')).toBe(-1);
  });
});

describe("renderMcpProfilerDrawer", () => {
  it("renders KPI summary and selectable profile rows from state.mcpPlan", () => {
    const f = load(["mcpDraft", "buildSampleMcpCatalog350", "mcpUsedProfileIds", "renderMcpProfilerDrawer"], {
      esc,
      errorsMarkup: () => "",
      progressMarkup: () => "",
      SNAPSHOT: { manifest: { ephemerals: [{ id: "studio-audio" }] } },
      state: {
        mcpDraft: { rawTools: "audio__list_track", maxPerProfile: "20", prefix: "studio" },
        mcpPicked: { "studio-video": true },
        mcpPlan: {
          summary: {
            totalTools: 350,
            profileCount: 18,
            maxToolsPerProfile: 20,
            baselineTokensPerTurn: 63000,
            peakProfileTokensPerTurn: 3600,
            estimatedTokensSavedPerTurn: 59400,
            reductionPct: 94.3,
          },
          profiles: [
            { id: "studio-audio", toolCount: 20, purpose: "Audio tools", tools: ["audio__list_track"] },
            { id: "studio-video", toolCount: 20, purpose: "Video tools", tools: ["video__list_clip"] },
          ],
        },
      },
    });
    const sample = f.buildSampleMcpCatalog350!() as string;
    expect(sample.split("\n")).toHaveLength(350);
    const html = f.renderMcpProfilerDrawer!() as string;
    expect(html).toContain("Profile MCP tools");
    expect(html).toContain("94.3%");
    expect(html).toContain("already in squad");
    expect(html).toContain('data-mcp-pick="studio-video" checked');
    expect(html).toContain("Add selected (1)");
  });

  it("renders connected gateway MCP servers with This squad badge, Inspect & split, and collapsed paste fallback", () => {
    const f = load(["mcpDraft", "buildSampleMcpCatalog350", "mcpUsedProfileIds", "renderMcpProfilerDrawer"], {
      esc,
      errorsMarkup: () => "",
      progressMarkup: () => "",
      SNAPSHOT: { manifest: { coordinator: { id: "bobby-digital" }, ephemerals: [] } },
      state: {
        mcpDraft: { rawTools: "", maxPerProfile: "20", prefix: "" },
        mcpServers: [
          { name: "bobby-browser", enabled: true, transport: "stdio", agents: ["bobby-digital"], inSquadAgents: ["bobby-digital"], filterCount: 0, excludeCount: 0, canProbe: true },
          { name: "gmail", enabled: true, transport: "stdio", agents: ["margaret"], inSquadAgents: [], filterCount: 8, excludeCount: 0, canProbe: true },
          { name: "paused", enabled: false, transport: "stdio", canProbe: true },
        ],
        mcpSelectedServers: { "bobby-browser": true, paused: true },
        mcpPluginGroups: [{ id: "plugin:workboard", label: "workboard", toolCount: 39, tools: ["workboard_list"] }],
      },
    });
    const html = f.renderMcpProfilerDrawer!() as string;
    expect(html).toContain("Connected MCP servers");
    expect(html).toContain("This squad");
    expect(html).toContain("Inspect &amp; split (1)");
    expect(html).toContain('data-mcp-inspect="bobby-browser"');
    expect(html).toContain('data-mcp-server="paused" disabled');
    expect(html).toContain('data-mcp-inspect="paused" disabled');
    expect(html).toContain("Gateway plugin toolsets (1)");
    expect(html).toContain('<details class="mcp-manual"><summary>Paste custom tool list (JSON or text)</summary>');
  });

  it("previews the clicked plugin toolset even when the paste field contains another catalog", () => {
    const post = vi.fn(async () => ({ ok: false }));
    const state = { mcpPluginGroups: [{ id: "plugin:board", tools: ["board_list", "board_get"] }] };
    const f = load(["mcpDraft", "clearMcpPreview", "runMcpProfilePreviewAction", "handleMcpProfilerClick"], {
      SNAPSHOT: { nonce: "nonce" },
      state,
      post,
      document: { querySelector: (selector: string) => selector.includes("[data-mcp-input]") ? { value: "old_catalog" } : null },
      render: () => {},
    });
    const target = {
      closest: (selector: string) => selector === "[data-mcp-plugin-group]" ? target : null,
      getAttribute: () => "plugin:board",
    };
    expect(f.handleMcpProfilerClick!(target)).toBe(true);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", expect.objectContaining({
      action: "mcp-profile-preview", args: { rawTools: "board_list\nboard_get", maxPerProfile: 20 },
    }), "drawer");
  });

  it("drops squad-specific selections and ignores a prior squad's pending catalog request", async () => {
    const previous = Promise.withResolvers<unknown>();
    const current = Promise.withResolvers<unknown>();
    const post = vi.fn().mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
    const state = {
      mcpServers: [{ name: "old" }],
      mcpPluginGroups: [{ id: "plugin:old" }],
      mcpSelectedServers: { old: true },
      mcpProbeResults: [{ name: "old" }],
      mcpServersBusy: false,
    };
    const f = load(["enterSquad", "fetchMcpServers"], {
      state, SNAPSHOT: { nonce: "nonce" }, post, CATALOG_GEN: 0, CATALOG_LOADING: false,
      newDashboardDesigner: vi.fn(), clearErrors: vi.fn(), applySkin: vi.fn(), refreshTitle: vi.fn(),
      go: vi.fn(), poll: vi.fn(), render: vi.fn(),
    });
    const oldRequest = f.fetchMcpServers!();
    f.enterSquad!();
    expect(state).toMatchObject({
      mcpServers: null, mcpPluginGroups: null, mcpSelectedServers: null, mcpProbeResults: null,
    });
    const newRequest = f.fetchMcpServers!();
    expect(post.mock.calls[0]?.[3]()).toBe(true);
    previous.resolve(null);
    await oldRequest;
    expect(state.mcpServersBusy).toBeTruthy();
    current.resolve({
      ok: true, pluginGroups: [{ id: "plugin:new" }],
      servers: [{ name: "new", enabled: true, canProbe: true, inSquadAgents: ["lead"] }],
    });
    await newRequest;
    expect(state).toMatchObject({
      mcpServersBusy: false, mcpServersError: "", mcpPluginGroups: [{ id: "plugin:new" }],
      mcpSelectedServers: { new: true },
    });
  });
});

describe("member and ephemeral facts profile parity", () => {
  it("names what the member is on by its status as a button to the card, and its newest finished card", () => {
    const f = load(["renderMemberFacts"], {
      esc,
      agoSaid: () => "2 h ago",
      state: { live: { gateway: { ok: false }, cards: { ok: true, data: { list: [
        { id: "d1", title: "Old", status: "done", agentId: "lead", completedAt: 5, updatedAt: 10 },
        { id: "d2", title: "Newer", status: "done", agentId: "lead", completedAt: 9, updatedAt: 9 },
        { id: "x1", title: "Other", status: "done", agentId: "else", updatedAt: 99 },
      ] } } } },
      SNAPSHOT: { workboard: { path: "/workboard/test" } },
      memberLive: () => ({ c: { counts: { review: 1 }, current: { id: "c9", title: "Draft <it>", status: "review" } } }),
      isHostMember: () => false,
      hostWorkspaceFor: () => "",
      memberTemplateRef: () => "",
      upCommand: () => "up",
      fmtTokens: (n: number) => String(n),
    });
    const html = f.renderMemberFacts!({ id: "lead", tier: "coordinator", source: "agent", workspaceState: "present", provisioned: true }) as string;
    expect(html).toContain('<button type="button" class="mnow ask" data-card="c9"><small>Waiting for your review</small><span>Draft &lt;it&gt;</span></button>');
    expect(html).toContain('<button type="button" class="mnow done" data-card="d2"><small>Last finished · 2 h ago</small><span>Newer</span></button>');
    expect(html).not.toContain('data-card="x1"');
  });

  it("opens a member's drawer on Chat with its settings folded below, and unfolds them when a save fails", () => {
    const scope = (errors: string) => ({
      esc,
      state: { saveBusy: false },
      SNAPSHOT: { manifest: { coordinator: { id: "lead" } } },
      errorsMarkup: () => errors,
      displayNameOf: (id: string) => (id === "vale" ? "Vale" : id),
      renderFormFields: () => "<fields></fields>",
      hostScanMarkup: () => "",
      progressMarkup: () => "",
    });
    const form = { kind: "member", id: "vale", isNew: false, fields: {} };
    const html = load(["renderForm"], scope("")).renderForm!(form, "<facts></facts>", "") as string;
    expect(html).toContain('<facts></facts><div class="mact"><button type="button" class="btn" data-first="1" data-chat-member="vale">Chat with Vale</button></div><details class="medit"><summary>Edit Vale</summary><div class="form"><fields></fields></div>');
    expect(load(["renderForm"], scope('<p class="err">bad</p>')).renderForm!(form, "", "")).toContain('<details class="medit" open>');
    const fresh = load(["renderForm"], scope("")).renderForm!({ kind: "member", isNew: true, fields: { source: "new" } }, "", "") as string;
    expect(fresh).not.toContain("medit");
    expect(fresh).toContain("<h2>Add member</h2>");
  });

  it("renders effort, skills count, and escaped persona in renderMemberFacts", () => {
    const f = load(["renderMemberFacts"], {
      esc,
      state: { live: null },
      SNAPSHOT: { workboard: { path: "/workboard/test" } },
      memberLive: () => ({}),
      isHostMember: () => false,
      hostWorkspaceFor: () => "",
      memberTemplateRef: () => "",
      upCommand: () => "up",
      fmtTokens: (n: number) => String(n),
    });
    const html = f.renderMemberFacts!({
      id: "lead",
      tier: "coordinator",
      source: "agent",
      workspaceState: "present",
      provisioned: true,
      model: "google/gemini-4-neon",
      effort: "xhigh",
      skills: ["skills/qa/SKILL.md", "skills/media/SKILL.md"],
      persona: "# Director\nVerify <final> assets.",
    }) as string;
    expect(html).toContain("Effort");
    expect(html).toContain("xhigh");
    expect(html).toContain("2 (skills/qa/SKILL.md, skills/media/SKILL.md)");
    expect(html).toContain("<summary>Persona</summary>");
    expect(html).toContain("Verify &lt;final&gt; assets.");
    expect(html).toContain('<p class="mlede">Coordinator</p>');
    expect(html).toContain('<span class="mstat dim"><b>Unknown</b><small>On the gateway</small></span>');
    expect(html).toContain('<details class="mmore"><summary>Details</summary><div class="kv"><span>Tier</span><span>Coordinator</span>');
    expect(html).not.toMatch(/COORDINATOR|PRESENT|Tokens 30d/);
  });
});

describe("allowed endpoints in the Guard drawer", () => {
  const snapshot = {
    nonce: "n1",
    openshellPolicies: [{ memberId: "dev", tier: "specialist", networkMode: "allowlist", yaml: "name: s-dev" }],
    manifest: {
      id: "s",
      coordinator: { id: "lead" },
      specialists: [
        { id: "dev", openshellPolicy: { allowEndpoints: [{ host: "example.com", port: 443, binaries: ["/usr/bin/curl"], protocol: "rest", access: "read-only" }] } },
      ],
      ephemerals: [],
    },
  };

  it("lists each allowed endpoint under its member with a Remove button that names it", () => {
    const f = load(["guardPoliciesMarkup"], { esc, SNAPSHOT: snapshot });
    const html = f.guardPoliciesMarkup!() as string;
    expect(html).toContain("example.com:443");
    expect(html).toContain('data-guard-revoke="1" data-guard-member="dev" data-guard-host="example.com" data-guard-port="443"');
    expect(html.split("data-guard-revoke=")).toHaveLength(2);
    expect(PANEL_APP_SOURCE).toContain('closest("[data-guard-revoke]")');
  });

  it("posts openshell-revoke with the member, host and port the button names", async () => {
    const posts: Array<[string, Record<string, unknown>]> = [];
    const state: Record<string, unknown> = { openshellBusy: false, openshellResult: "" };
    const ctx: Record<string, unknown> = {
      SNAPSHOT: snapshot,
      state,
      render: () => {},
      poll: () => {},
      setErrors: () => {},
      displayNameOf: (id: string) => id,
      post: async (path: string, body: Record<string, unknown>) => {
        posts.push([path, body]);
        return { ok: true };
      },
    };
    const runGuardRevoke = new Function(
      ...Object.keys(ctx),
      "async " + extractFunction(PANEL_APP_SOURCE, "runGuardRevoke") + "\nreturn runGuardRevoke;",
    )(...Object.values(ctx)) as (button: { getAttribute: (name: string) => string | null }) => Promise<void>;
    const attrs: Record<string, string> = { "data-guard-member": "dev", "data-guard-host": "example.com", "data-guard-port": "443" };
    await runGuardRevoke({ getAttribute: (name) => attrs[name] ?? null });
    expect(posts).toEqual([
      ["/plugins/clawsquads/panel/action", { nonce: "n1", action: "openshell-revoke", args: { member: "dev", host: "example.com", port: 443 } }],
    ]);
    expect(state.openshellResult).toBe("dev can no longer reach example.com:443.");
  });
});
