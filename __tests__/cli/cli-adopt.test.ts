import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { cliHarness } from "../helpers/cli-harness.js";

const team = {
  coordinator: { subagents: { allowAgents: ["researcher", "writer", "reviewer"], delegationMode: "prefer" } },
  researcher: { subagents: { allowAgents: [] } },
  writer: { subagents: { allowAgents: [] } },
  reviewer: { subagents: { allowAgents: [] } },
  loner: {},
  open: { subagents: { allowAgents: ["*"] } },
};

const host = (entries: Record<string, unknown>): ClawCommandRunner => async (args) => {
  if (args[0] === "agents") {
    return { code: 0, stdout: JSON.stringify(Object.keys(entries).map((id) => ({ id, workspace: `/ws/${id}` }))), stderr: "" };
  }
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") {
    return { code: 0, stdout: JSON.stringify(entries), stderr: "" };
  }
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") {
    return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  }
  if (args[0] === "config" && args[1] === "get") return { code: 1, stdout: "", stderr: "Config path valid but unset" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};

describe("clawsquads adopt", () => {
  it("writes a squad of host members from the coordinator's allowAgents", async () => {
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host(team) });
    await cli.run("clawsquads adopt", { coordinator: "coordinator", id: "team-alpha", json: true });
    const doc = out[0] as { manifestPath: string; members: string[] };
    expect(doc.members).toEqual(["coordinator", "researcher", "writer", "reviewer"]);
    const manifest = JSON.parse(await fs.readFile(doc.manifestPath, "utf8"));
    expect(manifest.coordinator).toMatchObject({ id: "coordinator", source: "host" });
    expect(manifest.specialists.map((m: { id: string; source: string }) => [m.id, m.source])).toEqual([
      ["researcher", "host"],
      ["writer", "host"],
      ["reviewer", "host"],
    ]);
  });

  it("refuses an unknown coordinator, one without a team, and a wildcard allowlist", async () => {
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host(team) });
    await expect(cli.run("clawsquads adopt", { coordinator: "ghost", id: "s1" })).rejects.toThrow(/not in agents.entries/);
    await expect(cli.run("clawsquads adopt", { coordinator: "loner", id: "s2" })).rejects.toThrow(/no subagents.allowAgents/);
    await expect(cli.run("clawsquads adopt", { coordinator: "open", id: "s3" })).rejects.toThrow(/allows any agent/);
  });
});
