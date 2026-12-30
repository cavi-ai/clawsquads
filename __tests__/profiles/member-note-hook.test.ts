import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createMemberNoteKeeper, registerMemberNoteHook } from "../../src/profiles/member/member-note-hook.js";
import { MEMBER_SKILL_PATH } from "../../src/profiles/member/member-skill.js";

function testManifest(name: string, root: string) {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "sync-squad",
    name,
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "atlas", role: "planner" },
    specialists: [{ id: "vale", domain: "delivery" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("member-note-hook real workspace doc sync", () => {
  it("serializes overlapping before_prompt_build and agent_end triggers on a real workspace without corruption", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-note-hook-"));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, "ws-atlas");
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, "AGENTS.md"), "# Atlas instructions\n\nExisting user guidance.\n", "utf8");
    await fs.writeFile(path.join(workspace, "IDENTITY.md"), "# Atlas\n\n- **Emoji:** compass\n", "utf8");

    let current = testManifest("Squad v1", root);
    let lookups = 0;
    const firstLookup = Promise.withResolvers<string | undefined>();
    const handlers = new Map<string, (_event: unknown, ctx?: { agentId?: string }) => unknown>();
    const warn = vi.fn();
    const api = {
      logger: { warn },
      on(event: string, handler: (_event: unknown, ctx?: { agentId?: string }) => unknown) {
        handlers.set(event, handler);
      },
    } as unknown as OpenClawPluginApi;

    registerMemberNoteHook(api, {
      squadForMember: (id) => {
        if (id !== "atlas") return undefined;
        lookups += 1;
        firstLookup.resolve(current.name);
        return current;
      },
      readHostConfig: () => ({ agents: { list: [{ id: "atlas", workspace }] } }),
    });

    const before = handlers.get("before_prompt_build");
    const after = handlers.get("agent_end");
    expect(before).toBeTypeOf("function");
    expect(after).toBeTypeOf("function");

    // Fire overlapping triggers while rotating the manifest from v1 -> v2.
    before!({}, { agentId: "atlas" });
    expect(await firstLookup.promise).toBe("Squad v1");
    current = testManifest("Squad v2", root);
    after!({}, { agentId: "atlas" });
    before!({}, { agentId: "atlas" });
    after!({}, { agentId: "atlas" });
    await Promise.resolve();
    expect(lookups).toBe(1);

    const skillFile = path.join(workspace, MEMBER_SKILL_PATH);
    const agentsFile = path.join(workspace, "AGENTS.md");
    const identityFile = path.join(workspace, "IDENTITY.md");

    // Wait for all 4 queued hook invocations to run and finish writing.
    await vi.waitFor(async () => {
      expect(lookups).toBe(4);
      const [skill, agents, identity] = await Promise.all([
        fs.readFile(skillFile, "utf8"),
        fs.readFile(agentsFile, "utf8"),
        fs.readFile(identityFile, "utf8"),
      ]);
      expect(skill).toContain("Squad v2");
      expect(agents).toContain("## Squad: Squad v2");
      expect(identity).toContain("**Squad:** Squad v2 (`sync-squad`)");
    });

    const [skill, agents, identity] = await Promise.all([
      fs.readFile(skillFile, "utf8"),
      fs.readFile(agentsFile, "utf8"),
      fs.readFile(identityFile, "utf8"),
    ]);

    expect(warn).not.toHaveBeenCalled();
    expect(skill).toContain("name: clawsquads-member");
    expect(skill).not.toContain("Squad v1");

    expect(agents).toContain("Existing user guidance.");
    expect(agents).not.toContain("Squad v1");
    expect(agents.match(/<!-- clawsquads:squad:sync-squad:begin -->/g)).toHaveLength(1);
    expect(agents.match(/<!-- clawsquads:squad:sync-squad:end -->/g)).toHaveLength(1);

    expect(identity).toContain("- **Emoji:** compass");
    expect(identity).not.toContain("Squad v1");
    expect(identity.match(/<!-- clawsquads:squad:sync-squad:begin -->/g)).toHaveLength(1);
    expect(identity.match(/<!-- clawsquads:squad:sync-squad:end -->/g)).toHaveLength(1);
  });

  it("updates all three workspace docs cleanly across concurrent createMemberNoteKeeper calls", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-note-keeper-"));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, "ws-atlas");
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, "AGENTS.md"), "# Atlas\n", "utf8");
    await fs.writeFile(path.join(workspace, "IDENTITY.md"), "# Identity\n", "utf8");

    let current = testManifest("Squad v1", root);
    let lookups = 0;
    const firstLookup = Promise.withResolvers<string | undefined>();
    const keep = createMemberNoteKeeper({
      squadForMember: (id) => {
        if (id !== "atlas") return undefined;
        lookups += 1;
        firstLookup.resolve(current.name);
        return current;
      },
      readHostConfig: () => ({ agents: { list: [{ id: "atlas", workspace }] } }),
    });

    const p1 = keep("atlas");
    expect(await firstLookup.promise).toBe("Squad v1");
    current = testManifest("Squad v2", root);
    const p2 = keep("atlas");
    current = testManifest("Squad v3", root);
    const p3 = keep("atlas");
    await Promise.resolve();
    expect(lookups).toBe(1);
    await Promise.all([p1, p2, p3]);
    expect(lookups).toBe(3);

    const [skill, agents, identity] = await Promise.all([
      fs.readFile(path.join(workspace, MEMBER_SKILL_PATH), "utf8"),
      fs.readFile(path.join(workspace, "AGENTS.md"), "utf8"),
      fs.readFile(path.join(workspace, "IDENTITY.md"), "utf8"),
    ]);
    expect(skill).toContain("Squad v3");
    expect(agents).toContain("## Squad: Squad v3");
    expect(agents.match(/<!-- clawsquads:squad:sync-squad:begin -->/g)).toHaveLength(1);
    expect(identity).toContain("**Squad:** Squad v3 (`sync-squad`)");
    expect(identity.match(/<!-- clawsquads:squad:sync-squad:begin -->/g)).toHaveLength(1);
  });
});
