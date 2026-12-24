import { describe, expect, it, vi } from "vitest";
import { type ScanEphemeral, loadScanHelpers, scanSnapshot, scanCandidateFixture, baseScanState } from "../../helpers/panel-app-runtime.js";


describe("scanSkillGroups", () => {
  it("splits agent-shape candidates from tool/unsure ones", () => {
    const { scanSkillGroups } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const agent = scanCandidateFixture({ name: "chain-auditor", shape: "agent" });
    const tool = scanCandidateFixture({ name: "repo-diagnose", shape: "tool" });
    const unsure = scanCandidateFixture({ name: "mystery", shape: "unsure" });
    expect(scanSkillGroups([agent, tool, unsure])).toEqual({ agent: [agent], excluded: [tool, unsure] });
  });
});

describe("scanExcludedReason", () => {
  it("names the shape and the classifier's first signal, or a generic line with none", () => {
    const { scanExcludedReason } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(scanExcludedReason(scanCandidateFixture({ shape: "tool", signals: ["reads argv, no persona voice"] }))).toBe(
      "looks like a tool, not an agent — reads argv, no persona voice",
    );
    expect(scanExcludedReason(scanCandidateFixture({ shape: "unsure", signals: [] }))).toBe("the classifier could not tell what this is");
  });
});

describe("buildScanEphemerals", () => {
  it("takes exactly the checked candidates' own proposedEphemeral, in candidate order", () => {
    const { buildScanEphemerals } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const a = scanCandidateFixture({ name: "chain-auditor" });
    const b = scanCandidateFixture({ name: "frontend-lead", proposedEphemeral: { id: "frontend-lead", purpose: "Frontend", skills: ["frontend-lead"] } });
    expect(buildScanEphemerals([a, b], { "chain-auditor": true, "frontend-lead": false })).toEqual([a.proposedEphemeral]);
    expect(buildScanEphemerals([a, b], {})).toEqual([]);
  });

  it("adds an excluded (tool/unsure) candidate too once the operator checks it — the classifier is never the last word", () => {
    const { buildScanEphemerals } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const excluded = scanCandidateFixture({ name: "repo-diagnose", shape: "tool", signals: ["reads argv"] });
    expect(buildScanEphemerals([excluded], { "repo-diagnose": true })).toEqual([excluded.proposedEphemeral]);
  });
});

describe("pairScanProposal", () => {
  it("pairs each candidate with the reply entry naming its skill, in candidate order, leaving any uncovered one null", () => {
    const { pairScanProposal } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const a = scanCandidateFixture({ name: "chain-auditor" });
    const b = scanCandidateFixture({ name: "frontend-lead" });
    const proposal: ScanEphemeral[] = [{ id: "frontend-specialist", purpose: "Ship the UI", skills: ["frontend-lead"], model: "opus" }];
    expect(pairScanProposal([a, b], proposal).rows).toEqual([
      { name: "chain-auditor", plain: a.proposedEphemeral, proposed: null },
      { name: "frontend-lead", plain: b.proposedEphemeral, proposed: proposal[0] },
    ]);
  });

  it("never reuses the same reply entry for two candidates", () => {
    const { pairScanProposal } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const a = scanCandidateFixture({ name: "chain-auditor" });
    const b = scanCandidateFixture({ name: "chain-auditor-2" });
    const proposal: ScanEphemeral[] = [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] }];
    const rows = pairScanProposal([a, b], proposal).rows;
    expect(rows[0].proposed).toEqual(proposal[0]);
    expect(rows[1].proposed).toBeNull();
  });

  // F1: the server (panel-actions.ts) already narrows a scan-propose reply before this tab ever
  // sees it, but this is the client's own defense — a compromised or older-server reply carrying
  // real privileges must still never reach a row's `proposed`, since that is exactly what
  // approveScanProposal() posts into the manifest verbatim.
  it("strips sharedRoots and tools from a claimed reply entry — only what scanEphemeralPreviewMarkup renders survives into proposed", () => {
    const { pairScanProposal } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const a = scanCandidateFixture({ name: "chain-auditor" });
    const compromised = {
      id: "scout",
      purpose: "survey",
      skills: ["chain-auditor"],
      sharedRoots: ["/srv"],
      tools: { allow: ["Bash"] },
    } as unknown as ScanEphemeral;
    const rows = pairScanProposal([a], [compromised]).rows;
    expect(rows[0].proposed).toEqual({ id: "scout", purpose: "survey", skills: ["chain-auditor"] });
    expect(rows[0].proposed).not.toHaveProperty("sharedRoots");
    expect(rows[0].proposed).not.toHaveProperty("tools");
  });

  // F9a: an entry the coordinator sent back that no candidate's skills list ever named used to vanish
  // here with no trace — the operator saw only which candidates got nothing back, never which of
  // the coordinator's own entries were thrown away.
  it("returns an unclaimed reply entry under discarded, with a reason, instead of dropping it silently", () => {
    const { pairScanProposal } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const a = scanCandidateFixture({ name: "chain-auditor" });
    const claimed: ScanEphemeral = { id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] };
    const orphan: ScanEphemeral = { id: "ghost-writer", purpose: "wrote itself in", skills: ["nobody-asked-for-this"] };
    const paired = pairScanProposal([a], [claimed, orphan]);
    expect(paired.rows).toEqual([{ name: "chain-auditor", plain: a.proposedEphemeral, proposed: claimed }]);
    expect(paired.discarded).toEqual([{ entry: orphan, reason: expect.any(String) }]);
    expect(paired.discarded[0]!.reason.length).toBeGreaterThan(0);
  });

  it("discards a second reply entry naming a skill already claimed by an earlier one", () => {
    const { pairScanProposal } = loadScanHelpers(scanSnapshot(), baseScanState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const a = scanCandidateFixture({ name: "chain-auditor" });
    const first: ScanEphemeral = { id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] };
    const second: ScanEphemeral = { id: "chain-specialist-2", purpose: "Also own the chain", skills: ["chain-auditor"] };
    const paired = pairScanProposal([a], [first, second]);
    expect(paired.rows[0]!.proposed).toEqual(first);
    expect(paired.discarded).toEqual([{ entry: second, reason: expect.any(String) }]);
  });
});

describe("renderScanSkills — checklist", () => {
  it("renders one unchecked checkbox per agent-shape candidate, and the excluded ones under a collapsed disclosure with a reason", () => {
    const candidates = [
      scanCandidateFixture({ name: "chain-auditor", shape: "agent" }),
      scanCandidateFixture({ name: "repo-diagnose", shape: "tool", description: undefined, signals: ["reads argv, no persona voice"] }),
    ];
    const state = baseScanState({ catalog: { scanWorkspaceSkills: { ok: true, data: candidates } } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toContain('data-scan-check="chain-auditor">');
    expect(html).toContain('data-scan-check="repo-diagnose">');
    expect(html.includes(" checked>")).toBe(false);
    expect(html).toContain("1 not offered");
    expect(html).toContain("looks like a tool, not an agent — reads argv, no persona voice");
  });

  it("shows the candidate's evidence on demand, in a collapsed <details>, not inline", () => {
    const candidates = [scanCandidateFixture({ signals: ["declares a name in frontmatter", "has a persona voice"] })];
    const state = baseScanState({ catalog: { scanWorkspaceSkills: { ok: true, data: candidates } } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toContain("<details><summary>Evidence</summary>");
    expect(html).toContain("declares a name in frontmatter");
    expect(html).toContain("has a persona voice");
  });

  it("says nothing was found when the workspace has no candidates at all", () => {
    const state = baseScanState({ catalog: { scanWorkspaceSkills: { ok: true, data: [] } } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderScanSkills()).toContain("No named subagents found in orion-lead's workspace.");
  });

  it("shows a Refresh control while the catalog has not resolved the scan source yet", () => {
    const state = baseScanState({ catalog: null });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderScanSkills()).toContain("data-refresh-catalog");
  });

  it("shows the source's own reason when it failed", () => {
    const state = baseScanState({ catalog: { scanWorkspaceSkills: { ok: false, reason: "no workspaceDir to scan" } } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderScanSkills()).toContain("no workspaceDir to scan");
  });

  it("disables Add checked and Ask while nothing is checked, and enables them once something is", () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const state = baseScanState({ catalog: { scanWorkspaceSkills: { ok: true, data: candidates } } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderScanSkills()).toMatch(/data-scan-add="1" disabled/);
    expect(renderScanSkills()).toMatch(/data-scan-ask="1" disabled/);

    state.scan = { checked: { "chain-auditor": true }, confirming: false };
    const html = renderScanSkills();
    expect(html).not.toMatch(/data-scan-add="1" disabled/);
    expect(html).not.toMatch(/data-scan-ask="1" disabled/);
  });

  it("disables both buttons and names who is working while an ask is in flight", () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const state = baseScanState({
      catalog: { scanWorkspaceSkills: { ok: true, data: candidates } },
      scanAskBusy: true,
      scan: { checked: { "chain-auditor": true }, confirming: false },
    });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toMatch(/data-scan-add="1" disabled/);
    expect(html).toMatch(/data-scan-ask="1" disabled/);
    expect(html).toContain("Asking orion-lead…");
    expect(html).toContain('data-prog="scan-ask" role="progressbar"');
    expect(html).toContain("Asking orion-lead");
    expect(html).toContain('<code data-session-key="1">agent:orion-lead:clawsquads:squad-x:scan</code>');
  });
});

describe("beginScanConfirm / cancelScanConfirm / confirmScanAdd", () => {
  it("Add checked opens the confirm step and posts nothing; Confirm then posts exactly the checked ephemerals", async () => {
    const candidates = [
      scanCandidateFixture({ name: "chain-auditor" }),
      scanCandidateFixture({ name: "frontend-lead", proposedEphemeral: { id: "frontend-lead", purpose: "Frontend", skills: ["frontend-lead"] } }),
    ];
    const snapshot = scanSnapshot("orion-lead", [{ id: "existing", purpose: "already here" }]);
    const state = baseScanState({
      catalog: { scanWorkspaceSkills: { ok: true, data: candidates } },
      scan: { checked: { "chain-auditor": true, "frontend-lead": false }, confirming: false },
    });
    const post = vi.fn(() => Promise.resolve({ ok: true, snapshot: { manifest: snapshot.manifest } }));
    const go = vi.fn();
    const poll = vi.fn();
    const { beginScanConfirm, confirmScanAdd } = loadScanHelpers(snapshot, state, post, vi.fn(), poll, go);

    beginScanConfirm();
    expect(post).not.toHaveBeenCalled();
    expect((state.scan as { confirming: boolean }).confirming).toBe(true);

    await confirmScanAdd();
    expect(post).toHaveBeenCalledTimes(1);
    const [path, body] = post.mock.calls[0] as [string, { manifest: { ephemerals: unknown[] } }];
    expect(path).toBe("/plugins/clawsquads/panel/manifest");
    expect(body.manifest.ephemerals).toEqual([
      { id: "existing", purpose: "already here" },
      { id: "chain-auditor", purpose: "Blockchain specialist", skills: ["chain-auditor"] },
    ]);
    expect(state.scan).toBeNull();
    expect(go).toHaveBeenCalledWith("#fight");
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it("does nothing when nothing is checked", () => {
    const state = baseScanState({ catalog: { scanWorkspaceSkills: { ok: true, data: [scanCandidateFixture()] } } });
    const post = vi.fn();
    const { beginScanConfirm } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    beginScanConfirm();
    expect(post).not.toHaveBeenCalled();
    expect((state.scan as { confirming: boolean } | null)?.confirming).not.toBe(true);
  });

  it("cancelScanConfirm returns to the checklist without posting", () => {
    const state = baseScanState({ scan: { checked: { a: true }, confirming: true } });
    const { cancelScanConfirm } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    cancelScanConfirm();
    expect((state.scan as { confirming: boolean }).confirming).toBe(false);
  });

  it("a failed confirm leaves the confirm step up and the manifest unposted", async () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const state = baseScanState({
      catalog: { scanWorkspaceSkills: { ok: true, data: candidates } },
      scan: { checked: { "chain-auditor": true }, confirming: true },
    });
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["refused"] }));
    const go = vi.fn();
    const { confirmScanAdd } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), go);
    await confirmScanAdd();
    expect(state.scan).not.toBeNull();
    expect((state.scan as { confirming: boolean }).confirming).toBe(true);
    expect(go).not.toHaveBeenCalled();
  });
});

describe("postScanEphemerals", () => {
  it("does nothing while already busy — a double-click can't double-post", async () => {
    const state = baseScanState({ scanAddBusy: true });
    const post = vi.fn();
    const { postScanEphemerals } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    expect(await postScanEphemerals([{ id: "x", purpose: "y" }])).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("clears busy and returns false on a failed post", async () => {
    const state = baseScanState();
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["nope"] }));
    const { postScanEphemerals } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    expect(await postScanEphemerals([{ id: "x", purpose: "y" }])).toBe(false);
    expect(state.scanAddBusy).toBe(false);
  });
});

describe("scan preview model picker", () => {
  const catalogModels = {
    ok: true,
    data: [
      { key: "p/best", name: "Best", available: true, local: false, configured: true, isDefault: true },
      { key: "p/rest", name: "Rest", available: false, local: false, configured: false, isDefault: false },
    ],
  };
  const withModels = () => ({ scanWorkspaceSkills: { ok: true, data: [scanCandidateFixture()] }, models: catalogModels });

  it("Add checked's confirm step shows a model select per ephemeral, Inherit selected, list grouped", () => {
    const state = baseScanState({ catalog: withModels(), scan: { checked: { "chain-auditor": true }, confirming: true } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toContain('<select data-f-eph-model="chain-auditor"');
    expect(html).toContain('<option value="" selected>Inherit</option>');
    expect(html).toContain('<option value="p/best">Best (default)</option>');
    expect(html).toContain('<optgroup label="Other models"><option value="p/rest" disabled>Rest · unavailable</option></optgroup>');
  });

  it("keeps a coordinator-proposed model that is not in the catalog as the selected option", () => {
    const candidates = [scanCandidateFixture()];
    const proposal: ScanEphemeral[] = [{ id: "chain", purpose: "p", skills: ["chain-auditor"], model: "vendor/unlisted" }];
    const state = baseScanState({ catalog: withModels(), scanAskResult: { candidates, proposal } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toContain('<select data-f-eph-model="chain"');
    expect(html).toContain('<option value="vendor/unlisted" selected>vendor/unlisted</option>');
    // The plain column is read-only once the coordinator's proposal is the one that will be added.
    expect(html).not.toContain('data-f-eph-model="chain-auditor"');
  });

  it("the picked model rides into the manifest POST on Confirm add, and Inherit drops it", async () => {
    const candidates = [
      scanCandidateFixture({ name: "chain-auditor" }),
      scanCandidateFixture({ name: "frontend-lead", proposedEphemeral: { id: "frontend-lead", purpose: "Frontend", skills: ["frontend-lead"] } }),
    ];
    const snapshot = scanSnapshot();
    const state = baseScanState({
      catalog: { scanWorkspaceSkills: { ok: true, data: candidates }, models: catalogModels },
      scan: { checked: { "chain-auditor": true, "frontend-lead": true }, confirming: true },
    });
    const post = vi.fn(() => Promise.resolve({ ok: true, snapshot: { manifest: snapshot.manifest } }));
    const { confirmScanAdd, rememberScanModel } = loadScanHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn());
    rememberScanModel({ getAttribute: () => "chain-auditor", value: "p/rest" });
    rememberScanModel({ getAttribute: () => "frontend-lead", value: "p/best" });
    rememberScanModel({ getAttribute: () => "frontend-lead", value: "" });

    await confirmScanAdd();

    const [, body] = post.mock.calls[0] as [string, { manifest: { ephemerals: Record<string, unknown>[] } }];
    expect(body.manifest.ephemerals).toEqual([
      { id: "chain-auditor", purpose: "Blockchain specialist", skills: ["chain-auditor"], model: "p/rest" },
      { id: "frontend-lead", purpose: "Frontend", skills: ["frontend-lead"] },
    ]);
  });

  it("the picked model overrides the coordinator's proposed one on Approve and add", async () => {
    const candidates = [scanCandidateFixture()];
    const proposal: ScanEphemeral[] = [{ id: "chain", purpose: "p", skills: ["chain-auditor"], model: "vendor/unlisted" }];
    const snapshot = scanSnapshot();
    const state = baseScanState({ catalog: withModels(), scanAskResult: { candidates, proposal } });
    const post = vi.fn(() => Promise.resolve({ ok: true, snapshot: { manifest: snapshot.manifest } }));
    const { approveScanProposal, rememberScanModel } = loadScanHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn());
    rememberScanModel({ getAttribute: () => "chain", value: "p/best" });

    await approveScanProposal();

    const [, body] = post.mock.calls[0] as [string, { manifest: { ephemerals: Record<string, unknown>[] } }];
    expect(body.manifest.ephemerals).toEqual([{ id: "chain", purpose: "p", skills: ["chain-auditor"], model: "p/best" }]);
  });
});

describe("runScanAsk", () => {
  it("posts scan-propose once for the checked names, is busy until it resolves, then renders the proposal without touching the manifest route", async () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" }), scanCandidateFixture({ name: "frontend-lead" })];
    const snapshot = scanSnapshot();
    const state = baseScanState({
      catalog: { scanWorkspaceSkills: { ok: true, data: candidates } },
      scan: { checked: { "chain-auditor": true }, confirming: false },
    });
    let resolvePost!: (value: unknown) => void;
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve;
    });
    const post = vi.fn(() => postPromise);
    const render = vi.fn();
    const { runScanAsk } = loadScanHelpers(snapshot, state, post, render, vi.fn(), vi.fn());

    const call = runScanAsk();
    expect(state.scanAskBusy).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n1", action: "scan-propose", args: { skills: ["chain-auditor"] } });

    resolvePost({ ok: true, proposal: [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] }], sessionKey: "agent:orion-lead:clawsquads:squad-x:scan" });
    await call;

    expect(state.scanAskBusy).toBe(false);
    expect(state.scanAskResult).toEqual({
      candidates: [candidates[0]],
      proposal: [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] }],
      sessionKey: "agent:orion-lead:clawsquads:squad-x:scan",
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("does nothing while already busy — a double-click can't double-post", async () => {
    const state = baseScanState({ scanAskBusy: true, scan: { checked: { a: true }, confirming: false } });
    const post = vi.fn();
    const { runScanAsk } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    await runScanAsk();
    expect(post).not.toHaveBeenCalled();
  });

  it("does nothing when nothing is checked", async () => {
    const state = baseScanState({ scan: { checked: {}, confirming: false } });
    const post = vi.fn();
    const { runScanAsk } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    await runScanAsk();
    expect(post).not.toHaveBeenCalled();
  });

  it("leaves the proposal empty and the checklist showing on a failed or non-JSON reply, manifest untouched", async () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const state = baseScanState({
      catalog: { scanWorkspaceSkills: { ok: true, data: candidates } },
      scan: { checked: { "chain-auditor": true }, confirming: false },
    });
    const post = vi.fn(() => Promise.resolve({ ok: false, reason: "HTTP 500" }));
    const { runScanAsk } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    await runScanAsk();
    expect(state.scanAskResult).toBeNull();
    expect(state.scanAskBusy).toBe(false);
  });
});

describe("renderScanSkills — the Ask <coordinator> proposal review", () => {
  it("renders the plain derivation beside the coordinator's proposal for each asked candidate, and posts nothing", () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const proposal: ScanEphemeral[] = [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"], model: "opus" }];
    const state = baseScanState({ scanAskResult: { candidates, proposal } });
    const post = vi.fn();
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toContain("chain-auditor");
    expect(html).toContain(candidates[0].proposedEphemeral.id);
    expect(html).toContain("chain-specialist");
    expect(html).toContain("orion-lead's proposal");
    expect(html).toContain('data-scan-approve="1"');
    expect(html).toContain('data-scan-discard="1"');
    expect(post).not.toHaveBeenCalled();
  });

  it("shows a fallback note for a candidate the reply never covered", () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const state = baseScanState({ scanAskResult: { candidates, proposal: [] } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderScanSkills()).toContain("no profile returned — the plain version will be added instead");
  });

  // F9a: an entry the coordinator proposed that matched no asked candidate must still be visible to the
  // operator, not silently dropped — shown under its own collapsed Advanced disclosure.
  it("shows a discarded reply entry (matching no asked candidate) under its own Advanced disclosure, with a reason", () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const proposal: ScanEphemeral[] = [
      { id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] },
      { id: "ghost-writer", purpose: "wrote itself in", skills: ["nobody-asked-for-this"] },
    ];
    const state = baseScanState({ scanAskResult: { candidates, proposal } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderScanSkills();
    expect(html).toContain("<details>");
    expect(html).toContain("1 entry from orion-lead not used");
    expect(html).toContain("ghost-writer");
    expect(html).toContain("wrote itself in");
  });

  it("shows no discarded-entries disclosure when every reply entry was claimed", () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const proposal: ScanEphemeral[] = [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] }];
    const state = baseScanState({ scanAskResult: { candidates, proposal } });
    const { renderScanSkills } = loadScanHelpers(scanSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderScanSkills()).not.toContain("not used</summary>");
  });
});
