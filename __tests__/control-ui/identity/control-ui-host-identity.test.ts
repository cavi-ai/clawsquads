import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createHostIdentityResolver } from "../../../src/control-ui/identity/host-identity.js";

const DATA_URI = "data:image/png;base64,aGVsbG8=";

function workspace(files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "cs-hostid-")));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

// A real OpenClawConfig value; the SDK resolvers are the host's own, not stubs.
function resolverFor(agents: unknown) {
  return createHostIdentityResolver(() => ({ agents }) as never);
}

describe("createHostIdentityResolver", () => {
  it("reads the agents.list roster form", () => {
    const host = resolverFor({ list: [{ id: "atlas", identity: { name: "Atlas", emoji: "A", avatar: "https://cdn.example.com/a.png" } }] });
    expect(host("atlas")).toEqual({ avatar: { kind: "remote", url: "https://cdn.example.com/a.png" }, name: "Atlas", emoji: "A" });
  });

  it("reads the agents.entries roster form", () => {
    const host = resolverFor({ entries: { vale: { identity: { avatar: DATA_URI } } } });
    expect(host("vale")).toEqual({ avatar: { kind: "data", url: DATA_URI } });
  });

  it("normalizes the id when matching the roster", () => {
    const host = resolverFor({ list: [{ id: "Atlas", identity: { emoji: "A" } }] });
    expect(host("atlas")).toEqual({ emoji: "A" });
  });

  it("accepts an http url, which the plugin used to refuse", () => {
    const host = resolverFor({ list: [{ id: "atlas", identity: { avatar: "http://h.example/a.png" } }] });
    expect(host("atlas")?.avatar).toEqual({ kind: "remote", url: "http://h.example/a.png" });
  });

  it("falls back to the workspace IDENTITY.md avatar, resolved inside the host workspace", () => {
    const ws = workspace({ "IDENTITY.md": "- Name: Rue\n- Avatar: avatars/rue.png\n", "avatars/rue.png": "PNG" });
    const host = resolverFor({ list: [{ id: "rue", workspace: ws }] });
    expect(host("rue")?.avatar).toEqual({ kind: "local", filePath: path.join(ws, "avatars", "rue.png") });
  });

  it("resolves a config avatar file against the host workspace, not a squad private root", () => {
    const ws = workspace({ "pic.webp": "W" });
    const host = resolverFor({ list: [{ id: "atlas", workspace: ws, identity: { avatar: "pic.webp" } }] });
    expect(host("atlas")?.avatar).toEqual({ kind: "local", filePath: path.join(ws, "pic.webp") });
  });

  it("refuses an avatar file that escapes the workspace", () => {
    const ws = workspace();
    const host = resolverFor({ list: [{ id: "atlas", workspace: ws, identity: { avatar: "../../etc/pic.png" } }] });
    expect(host("atlas")).toBeUndefined();
  });

  it("returns nothing for an id the host roster does not hold", () => {
    const host = resolverFor({ list: [{ id: "atlas", identity: { emoji: "A" } }] });
    expect(host("scout")).toBeUndefined();
  });

  it("clips name and emoji to the host's display limits", () => {
    const host = resolverFor({ list: [{ id: "atlas", identity: { name: "n".repeat(80), emoji: "e".repeat(40) } }] });
    expect(host("atlas")?.name).toHaveLength(50);
    expect(host("atlas")?.emoji).toHaveLength(16);
  });
});

describe("createHostIdentityResolver: workspace IDENTITY.md name and emoji", () => {
  const roster = (ws: string, identity?: Record<string, string>) => resolverFor({ list: [{ id: "rue", workspace: ws, ...(identity ? { identity } : {}) }] });

  it("uses IDENTITY.md name and emoji when config has none", () => {
    const ws = workspace({ "IDENTITY.md": "# IDENTITY.md\n\n- **Name:** Rue\n- **Emoji:** 🦊\n- Creature: fox\n" });
    expect(roster(ws)("rue")).toEqual({ name: "Rue", emoji: "🦊" });
  });

  it("config wins per field; IDENTITY.md fills only the empty one", () => {
    const ws = workspace({ "IDENTITY.md": "- Name: FileName\n- Emoji: 🦊\n" });
    expect(roster(ws, { name: "CfgName" })("rue")).toEqual({ name: "CfgName", emoji: "🦊" });
    expect(roster(ws, { name: "CfgName", emoji: "C" })("rue")).toEqual({ name: "CfgName", emoji: "C" });
  });

  it("a blank config name falls through to IDENTITY.md", () => {
    const ws = workspace({ "IDENTITY.md": "- Name: FileName\n" });
    expect(roster(ws, { name: "   " })("rue")).toEqual({ name: "FileName" });
  });

  it("a missing IDENTITY.md means no identity", () => {
    expect(roster(workspace())("rue")).toBeUndefined();
  });

  it("a malformed IDENTITY.md and template placeholders mean no identity", () => {
    const junk = workspace({ "IDENTITY.md": "no colons here\n\u0000\u0001 binary ::\nName\n" });
    expect(roster(junk)("rue")).toBeUndefined();
    const template = workspace({ "IDENTITY.md": "- **Name:** *(pick something you like)*\n- **Emoji:** *(your signature - pick one that feels right)*\n" });
    expect(roster(template)("rue")).toBeUndefined();
  });

  it("an oversized IDENTITY.md means no identity", () => {
    const ws = workspace({ "IDENTITY.md": `- Name: Rue\n${"x".repeat(4 * 1024 * 1024)}` });
    expect(roster(ws)("rue")).toBeUndefined();
  });

  it("clips IDENTITY.md name and emoji to the host's display limits", () => {
    const ws = workspace({ "IDENTITY.md": `- Name: ${"n".repeat(80)}\n- Emoji: ${"e".repeat(40)}\n` });
    const id = roster(ws)("rue");
    expect(id?.name).toHaveLength(50);
    expect(id?.emoji).toHaveLength(16);
  });

  it("refuses an IDENTITY.md that is a symlink out of the workspace", () => {
    const outside = workspace({ "elsewhere.md": "- Name: Intruder\n- Emoji: X\n" });
    const ws = workspace();
    symlinkSync(path.join(outside, "elsewhere.md"), path.join(ws, "IDENTITY.md"));
    expect(roster(ws)("rue")).toBeUndefined();
  });

  it("picks up an edited IDENTITY.md (cache revalidated by stat)", () => {
    const ws = workspace({ "IDENTITY.md": "- Name: One\n" });
    const host = roster(ws);
    expect(host("rue")?.name).toBe("One");
    writeFileSync(path.join(ws, "IDENTITY.md"), "- Name: Two!\n");
    expect(host("rue")?.name).toBe("Two!");
  });
});
