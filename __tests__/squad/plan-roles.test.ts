import { describe, expect, it } from "vitest";
import { parseHostCatalog } from "../../src/host/catalog/model-catalog.js";
import { PRIVATE_MEMORY_TOOLS } from "../../src/manifest/squad-manifest.js";
import { parsePlanRoles, planRoleMatrix } from "../../src/squad/routing/plan-roles.js";

const catalog = parseHostCatalog([
  { key: "host/reader", available: true, local: false, input: "text+image", tags: ["default"] },
  { key: "llamacpp/compact", available: true, local: true, input: "text" },
  { key: "llamacpp/vision", available: false, local: true, input: "text+image" },
  { key: "host/video", available: true, local: false },
  { key: "offline/audio", available: true, local: true, input: "text+audio" },
], [{ provider: "offline", status: "failed" }]).map((row) => ({ ...row, isDefault: row.tags.includes("default") }));

describe("squad_plan_context role matrix", () => {
  it("distinguishes task-scoped work, owned private notes and direct responsibilities", () => {
    const { roles, mode } = parsePlanRoles([
      { id: "proof", role: "Check claims" },
      { id: "notes", role: "Compare findings", needsMemory: true },
      { id: "publish", role: "Own the brief", ownsDeliverables: true, needsMemory: true },
      { id: "contact", role: "Talk to clients", directChat: true },
      { id: "route", role: "Route work", delegates: true },
    ], undefined);
    const rows = planRoleMatrix(roles, catalog, mode);
    expect(mode).toBe("current");
    expect(rows.map((row) => row.tier)).toEqual(["ephemeral", "hybrid", "specialist", "specialist", "specialist"]);
    expect(rows[1]).toMatchObject({ ownerRequired: true, memory: "private", requiredTools: PRIVATE_MEMORY_TOOLS });
    expect(rows.every((row) => row.model === "host/reader")).toBe(true);
    expect(rows[2]?.reason).toContain("Workboard");
    expect(rows[3]?.reason).toContain("direct");
    expect(rows[4]?.reason).toContain("delegate");
  });

  it("respects local-only and requires positive evidence for requested inputs", () => {
    const { roles, mode } = parsePlanRoles([
      { id: "reader", role: "Review notes" },
      { id: "review", role: "Check screenshots" },
      { id: "listen", role: "Transcribe speech" },
      { id: "cut", role: "Review video" },
    ], "local-only");
    const local = planRoleMatrix(roles, catalog, mode);
    expect(local.map((row) => row.model)).toEqual(["llamacpp/compact", null, null, null]);
    expect(local[1]?.modelWhy).toContain("text + image");
    expect(local[2]?.modelWhy).toContain("text + audio");
    expect(local[3]?.modelWhy).toContain("text + video");
    const preferred = planRoleMatrix(roles, catalog, "prefer-local");
    expect(preferred.map((row) => row.model)).toEqual(["llamacpp/compact", "host/reader", null, null]);
  });

  it("leaves a request without roles alone and refuses ambiguous, invalid or oversized input", () => {
    const role = { id: "editor", role: "Edit the brief" };
    expect(parsePlanRoles(undefined, undefined)).toEqual({ roles: [], mode: "current" });
    expect(() => parsePlanRoles([role, role], "current")).toThrow(/distinct/);
    expect(() => parsePlanRoles([role], "unverified")).toThrow(/modelRouting/);
    for (const roles of [
      [], [{ ...role, id: "../secret" }], [{ ...role, role: "  " }], [{ ...role, role: "a".repeat(121) }],
      [{ ...role, delegates: ["other"] }], [{ ...role, model: "injected/model" }],
      Array.from({ length: 33 }, (_, index) => ({ ...role, id: "role-" + index })),
    ]) expect(() => parsePlanRoles(roles, "current")).toThrow(/1–32/);
  });
});
