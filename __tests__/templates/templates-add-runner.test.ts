import { describe, expect, it } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { createTemplatesAddRunner } from "../../src/templates/templates-add-runner.js";

const result = (code: number, stdout: string, stderr = ""): ClawCommandResult => ({ code, stdout, stderr });

function recorder(reply: ClawCommandResult) {
  const calls: string[][] = [];
  return {
    calls,
    run: async (args: string[]) => {
      calls.push(args);
      return reply;
    },
  };
}

describe("createTemplatesAddRunner", () => {
  it("adds the member from its source under the member's id, with no consent flags", async () => {
    const host = recorder(result(0, JSON.stringify({ status: "complete", agentId: "member-two" })));
    const outcome = await createTemplatesAddRunner(host.run)({ id: "member-two", source: "/squad/templates/member-two" });
    expect(outcome).toEqual({ ok: true });
    expect(host.calls).toEqual([
      ["templates", "add", "/squad/templates/member-two", "--agent-id", "member-two", "--json"],
    ]);
  });

  // The refusal 2026.12.15-beta.2 prints for any local Template project.
  const riskRefusal = JSON.stringify({
    status: "failed",
    error: { code: "clawhub_risk_acknowledgement_required", message: "Template and dependency trust warnings require --acknowledge-clawhub-risk or interactive confirmation." },
    warnings: ["Local Template project: not published to or scanned by ClawHub. Review the project before installing."],
  });

  it("shows the host's trust warnings and names the operator's flag when the Add needs review", async () => {
    const host = recorder(result(1, riskRefusal));
    const outcome = await createTemplatesAddRunner(host.run)({ id: "member-two", source: "/squad/templates/member-two" });
    expect(outcome).toEqual({
      ok: false,
      errors: [
        'templates add /squad/templates/member-two for "member-two" needs the operator\'s review: ' +
        "Local Template project: not published to or scanned by ClawHub. Review the project before installing.. " +
        "Review the Template, then rerun with --acknowledge-template-risk",
      ],
    });
  });

  it("forwards the acknowledgement only when the operator passed it", async () => {
    const host = recorder(result(0, JSON.stringify({ status: "complete", agentId: "member-two" })));
    const outcome = await createTemplatesAddRunner(host.run, { acknowledgeTemplateRisk: true })({ id: "member-two", source: "/pkg" });
    expect(outcome).toEqual({ ok: true });
    expect(host.calls).toEqual([["templates", "add", "/pkg", "--agent-id", "member-two", "--acknowledge-clawhub-risk", "--json"]]);
  });

  it("reports the host's own reason for any other refusal", async () => {
    const host = recorder(result(1, JSON.stringify({ status: "failed", error: { code: "project_not_found", message: "No Template project found" } })));
    const outcome = await createTemplatesAddRunner(host.run)({ id: "member-two", source: "@publisher/researcher" });
    expect(outcome.ok === false && outcome.errors[0]).toMatch(/^templates add @publisher\/researcher for "member-two" failed: /);
  });

  it("refuses a result whose agent landed under another id", async () => {
    const host = recorder(result(0, JSON.stringify({ status: "complete", agentId: "member-two-2" })));
    const outcome = await createTemplatesAddRunner(host.run)({ id: "member-two", source: "/pkg" });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.errors[0]).toMatch(/created "member-two-2" instead of "member-two"/);
  });

  it("never runs the host without a source", async () => {
    const host = recorder(result(0, "{}"));
    const outcome = await createTemplatesAddRunner(host.run)({ id: "member-two", source: "" });
    expect(outcome).toEqual({ ok: false, errors: ['member "member-two" has no template source'] });
    expect(host.calls).toEqual([]);
  });
});
