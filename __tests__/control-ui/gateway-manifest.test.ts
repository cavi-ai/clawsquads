import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLAWSQUADS_GATEWAY_METHODS } from "../../src/control-ui/gateway-methods.js";

describe("official OpenClaw plugin manifest contract", () => {
  it("declares valid controlUi, uiCapabilities, and dashboard bindings matching registered RPCs", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../openclaw.plugin.json", import.meta.url), "utf8")) as {
      controlUi: { entry: string; styles: string[] };
      uiCapabilities: string[];
      dashboard: {
        dataBindings: Array<{ id: string; method: string }>;
        actionVerbs: Array<{ id: string; method: string }>;
      };
    };

    expect(manifest.controlUi.entry).toMatch(/^dist\/(?:[\w-][\w.-]*\/)+[\w-][\w.-]*\.m?js$/);
    expect(manifest.controlUi.entry).toBe("dist/control-ui/index.js");
    expect(manifest.controlUi.styles).toEqual(["dist/control-ui/index.css"]);
    expect(manifest.uiCapabilities).toEqual(expect.arrayContaining(["page", "panel", "accessory", "widget", "inline"]));

    // The host refuses to install a plugin whose dashboard ids break its capability-id rule.
    for (const entry of [...manifest.dashboard.dataBindings, ...manifest.dashboard.actionVerbs]) {
      expect(entry.id).toMatch(/^[a-z0-9][a-z0-9._-]*$/u);
    }
    const registered = new Set<string>(CLAWSQUADS_GATEWAY_METHODS);
    for (const binding of manifest.dashboard.dataBindings) {
      expect(binding.id).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(registered.has(binding.method)).toBe(true);
    }
    for (const verb of manifest.dashboard.actionVerbs) {
      expect(verb.id).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(registered.has(verb.method)).toBe(true);
    }

    const verbs = new Map(
      (manifest.dashboard.actionVerbs as Array<{ id: string; method: string; paramShape?: { properties?: Record<string, unknown>; required?: string[] } }>)
        .map((v) => [v.id, v]),
    );
    const startSchema = verbs.get("workflow.start")?.paramShape;
    expect(startSchema?.properties).toHaveProperty("engine");
    expect(startSchema?.properties).toHaveProperty("session");
    expect(verbs.get("card.assign")?.paramShape?.properties).toHaveProperty("session");
    const approveSchema = verbs.get("workflow.approve")?.paramShape;
    expect(approveSchema?.required).toEqual(["squadId", "workflowId"]);
    for (const key of ["engine", "runId", "token", "approvalId", "threadId", "approved", "cancel"]) {
      expect(approveSchema?.properties).toHaveProperty(key);
    }
    expect(approveSchema?.properties?.confirm).toEqual({ type: "boolean" });

    for (const [id, method] of [
      ["card.approve", "clawsquads.card.approve"],
      ["card.retry", "clawsquads.card.retry"],
    ] as const) {
      const verb = verbs.get(id);
      expect(verb?.method).toBe(method);
      expect(verb?.paramShape).toEqual({
        type: "object",
        additionalProperties: false,
        properties: {
          squadId: { type: "string", minLength: 1 },
          cardId: { type: "string", minLength: 1 },
          expectedUpdatedAt: { type: "integer", minimum: 0 },
        },
        required: ["squadId", "cardId"],
      });
    }

    const cancelVerb = verbs.get("card.cancel");
    expect(cancelVerb?.method).toBe("clawsquads.card.cancel");
    expect(cancelVerb?.paramShape).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        squadId: { type: "string", minLength: 1 },
        cardId: { type: "string", minLength: 1 },
        expectedUpdatedAt: { type: "integer", minimum: 0 },
        archiveRunning: { type: "boolean" },
        confirm: { type: "boolean" },
      },
      required: ["squadId", "cardId"],
    });
  });
});
