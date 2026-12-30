import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { readBudgetUsage, squadBudgetRefusal } from "../../src/ledger/member-budget.js";
import { openLedger } from "../../src/ledger/store.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { backingAgentId } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { registerWorkflowAssignGate } from "../../src/workflow/assign-gate.js";
import { fakeToolApi } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

describe("a shared member's own budget", () => {
  it("binds every squad it serves, counting its runs for each of them", async () => {
    const { home, alpha } = baseSquads();
    const limitedHome: SquadManifest = {
      ...home,
      specialists: home.specialists.map((member) => (member.id === "scout" ? { ...member, budget: { tokens: 100, period: "day" as const } } : member)),
    };
    const ledgerDir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-home-budget-"));
    const ledger = openLedger(path.join(ledgerDir, "ledger.sqlite"));
    const now = Date.now();
    // The runs scout did for alpha count against the budget its home squad set.
    ledger.recordAgentRun({
      runId: "burn-scout-for-alpha",
      member: "scout",
      squadId: "alpha-team",
      startedAt: now - 1000,
      endedAt: now,
      success: true,
      inputTokens: 150,
      outputTokens: 0,
      tokens: 150,
      calls: 1,
    });
    const byMember = new Map([["alpha-lead", alpha], ["alpha-dev", alpha], ["scout", limitedHome]]);
    const { api, emit } = fakeToolApi(() => ({}));
    registerWorkflowAssignGate(api, {
      squadForMember: (id) => byMember.get(id),
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      ledger,
      now: () => now,
    });
    try {
      const decision = await emit("before_tool_call", { toolName: "squad_assign", params: { member: "scout" } }, { agentId: "alpha-lead" });
      expect(decision).toMatchObject({ block: true });
      expect(String((decision as { blockReason: string }).blockReason)).toContain("scout is over budget: 150 of 100 tokens");
      const allowed = await emit("before_tool_call", { toolName: "squad_assign", params: { member: "alpha-dev" } }, { agentId: "alpha-lead" });
      expect(allowed).toBeUndefined();

      byMember.set("scout", {
        ...limitedHome,
        specialists: limitedHome.specialists.map((member) => member.id === "scout" ? { ...member, sharedWith: [] } : member),
      });
      const revoked = await emit("before_tool_call", { toolName: "squad_assign", params: { member: "scout" } }, { agentId: "alpha-lead" });
      expect(revoked).toBeUndefined();

      byMember.set("scout", limitedHome);
      byMember.set("alpha-lead", {
        ...alpha,
        sharedMembers: alpha.sharedMembers?.map((ref) => ({ ...ref, homeSquad: "old-home" })),
      });
      const mismatched = await emit("before_tool_call", { toolName: "squad_assign", params: { member: "scout" } }, { agentId: "alpha-lead" });
      expect(mismatched).toBeUndefined();
    } finally {
      ledger.close();
      await fs.rm(ledgerDir, { recursive: true, force: true });
    }
  });

  it("counts backed ephemeral agent usage toward the squad budget", async () => {
    const { alpha } = baseSquads();
    const budgeted: SquadManifest = {
      ...alpha,
      budget: { tokens: 100, period: "day" },
      ephemerals: [{ id: "worker", purpose: "Run checks", isolation: "backing", tools: { allow: ["read"] } }],
    };
    const backing = backingAgentId(budgeted.id, "worker");
    const ledgerDir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-eph-budget-"));
    const ledger = openLedger(path.join(ledgerDir, "ledger.sqlite"));
    const now = Date.now();
    try {
      ledger.recordAgentRun({
        runId: "burn-backing",
        member: backing,
        squadId: budgeted.id,
        startedAt: now - 1000,
        endedAt: now,
        success: true,
        inputTokens: 120,
        outputTokens: 0,
        tokens: 120,
        calls: 1,
      });
      const usage = readBudgetUsage(budgeted, ledger, now, { members: new Set(["alpha-dev"]) });
      expect(usage.squad).toMatchObject({ used: 120, paused: true });
      expect(squadBudgetRefusal(budgeted, ledger, now, "alpha-dev", () => undefined)).toMatch(/120 of 100 tokens/);
    } finally {
      ledger.close();
      await fs.rm(ledgerDir, { recursive: true, force: true });
    }
  });
});
