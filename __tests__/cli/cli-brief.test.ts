import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { cliHarness } from "../helpers/cli-harness.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function home() {
  const squadsDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-brief-cli-")));
  roots.push(squadsDir);
  await fs.mkdir(path.join(squadsDir, "press"), { recursive: true });
  await fs.writeFile(
    path.join(squadsDir, "press", "squad.json"),
    JSON.stringify({
      schemaVersion: 1,
      version: "1.4.0",
      id: "press",
      sharedDir: path.join(squadsDir, "press", "shared"),
      privateRoot: path.join(squadsDir, "press", "private"),
      coordinator: { id: "lead", role: "editor" },
      specialists: [{ id: "scout", role: "researcher", domain: "research" }],
      ephemerals: [{ id: "pdf-reader", purpose: "Read a PDF" }],
      workflows: [{ id: "story", goal: "Publish a story", steps: [{ id: "sources", title: "Find sources", runner: "scout" }] }],
    }),
  );
  const out: any[] = [];
  const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: async () => ({ code: 1, stdout: "", stderr: "unexpected" }) }, { squadsDir });
  return { cli, out };
}

describe("clawsquads brief", () => {
  it("prints the coordinator's brief as JSON by default, and another member's by id", async () => {
    const { cli, out } = await home();
    await cli.run("clawsquads brief", { squad: "press", json: true });
    await cli.run("clawsquads brief", { squad: "press", member: "scout", json: true });
    expect(out[0].member).toBe("lead");
    expect(out[0].brief).toMatchObject({ schemaVersion: 1, squad: { id: "press", version: "1.4.0" }, self: { id: "lead", tier: "coordinator" } });
    expect(out[0].brief.routing.map((route: { kind: string; to: string }) => route.kind + ":" + route.to)).toEqual(["member:scout", "workflow:story", "profile:pdf-reader"]);
    expect(out[1].brief.self).toEqual({ id: "scout", tier: "specialist", role: "researcher", domain: "research" });
    expect(out[1].brief.members.map((member: { id: string }) => member.id)).toEqual(["lead"]);
  });

  it("prints the routing block and the workflow steps as text", async () => {
    const { cli } = await home();
    await cli.run("clawsquads brief", { squad: "press" });
    const text = cli.logs.join("\n");
    expect(text).toContain("Squad press 1.4.0: brief of lead (coordinator)");
    expect(text).toContain("- `scout`: researcher; owns research");
    expect(text).toContain("  1. sources, run by scout: Find sources");
  });

  it("names the squad's members when the id is not one of them", async () => {
    const { cli } = await home();
    await expect(cli.run("clawsquads brief", { squad: "press", member: "ghost" })).rejects.toThrow('"ghost" is not a standing member of squad press. Members: lead, scout.');
  });
});
