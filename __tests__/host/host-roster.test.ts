import { describe, expect, it, vi } from "vitest";

import { listHostAgents, listHostAgentsFromConfig } from "../../src/host/host-roster.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

function runner(result: ClawCommandResult): ClawCommandRunner {
  return vi.fn(async () => result);
}

describe("listHostAgents", () => {
  it("parses a top-level array", async () => {
    const agents = await listHostAgents(
      runner(ok('[{"id":"atlas","workspace":"/s/private/atlas","model":"m1"}]')),
    );
    expect(agents).toEqual([{ id: "atlas", workspace: "/s/private/atlas", model: "m1" }]);
  });

  it("parses an { agents: [...] } wrapper", async () => {
    const agents = await listHostAgents(runner(ok('{"agents":[{"id":"vale"}]}')));
    expect(agents).toEqual([{ id: "vale" }]);
  });

  it("skips a [plugins] log prefix before the array", async () => {
    const agents = await listHostAgents(
      runner(ok('[plugins] loaded\n[\n  { "id": "atlas" }\n]\n')),
    );
    expect(agents).toEqual([{ id: "atlas" }]);
  });

  it("keeps only the five known string fields, and only when they are strings", async () => {
    const agents = await listHostAgents(
      runner(
        ok(
          '[{"id":"atlas","workspace":"/w","model":42,"identityName":"Atlas","identityEmoji":null,"identityAvatarUrl":"http://x"}]',
        ),
      ),
    );
    expect(agents).toEqual([
      { id: "atlas", workspace: "/w", identityName: "Atlas", identityAvatarUrl: "http://x" },
    ]);
  });

  it("drops entries with no string id", async () => {
    const agents = await listHostAgents(runner(ok('[{"workspace":"/w"},{"id":"atlas"}]')));
    expect(agents).toEqual([{ id: "atlas" }]);
  });

  it("throws the command's error message on a non-zero exit", async () => {
    await expect(listHostAgents(runner(fail('{"message":"agents_list_failed"}')))).rejects.toThrow(
      "agents_list_failed",
    );
  });

  it("throws when there is no JSON to parse", async () => {
    await expect(listHostAgents(runner(ok("not json")))).rejects.toThrow(
      "agents list returned no JSON",
    );
  });
});

describe("listHostAgentsFromConfig", () => {
  it("returns null for empty or minimal configs without entries or list", () => {
    expect(listHostAgentsFromConfig(undefined)).toBeNull();
    expect(listHostAgentsFromConfig({})).toBeNull();
    expect(listHostAgentsFromConfig({ agents: { defaults: { sandbox: { mode: "all" } } } })).toBeNull();
  });

  it("reads agents.entries and agents.list with defaults inheritance and identity fields", () => {
    const out = listHostAgentsFromConfig({
      agents: {
        defaults: { model: { primary: "anthropic/claude-opus-4-6" }, workspace: "/srv/default" },
        entries: {
          lead: { default: true, workspace: "/srv/lead", identity: { name: "Lead", emoji: "🧭", avatar: "https://example.com/a.png" } },
        },
        list: [{ id: "worker", model: "openai/gpt-5", workspace: "/srv/worker" }],
      },
    });
    expect(out).toEqual([
      {
        id: "lead",
        isDefault: true,
        workspace: "/srv/lead",
        model: "anthropic/claude-opus-4-6",
        identityName: "Lead",
        identityEmoji: "🧭",
        identityAvatarUrl: "https://example.com/a.png",
      },
      {
        id: "worker",
        workspace: "/srv/worker",
        model: "openai/gpt-5",
      },
    ]);
  });
});
