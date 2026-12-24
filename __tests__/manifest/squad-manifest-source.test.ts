import { describe, expect, it } from "vitest";

import { listFirstClassMembers, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { coordinatorInput as base } from "../helpers/manifest-fixtures.js";

describe("standing member source", () => {
  it("defaults to agent for the coordinator and every specialist", () => {
    const result = parseSquadManifest({ ...base, specialists: [{ id: "vale", domain: "delivery" }] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.coordinator.source).toBe("agent");
    expect(result.manifest.specialists[0]!.source).toBe("agent");
    expect(listFirstClassMembers(result.manifest).map((m) => m.source)).toEqual(["agent", "agent"]);
  });

  it("takes template as an explicit opt-in with its source", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { id: "atlas", role: "planner", source: "template", template: "./templates/atlas" },
      specialists: [{ id: "vale", domain: "delivery", source: "agent" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(listFirstClassMembers(result.manifest).map((m) => m.source)).toEqual(["template", "agent"]);
  });

  it("refuses the removed claw source", () => {
    const result = parseSquadManifest({ ...base, coordinator: { id: "atlas", source: "claw" } });
    expect(result.ok).toBe(false);
  });

  it("accepts host on a specialist and on the coordinator", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { id: "tony", role: "planner", source: "host" },
      specialists: [{ id: "vale", domain: "delivery", source: "host" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.coordinator.source).toBe("host");
    expect(result.manifest.specialists[0]!.source).toBe("host");
  });

  it("refuses any other value, naming the path", () => {
    const result = parseSquadManifest({ ...base, coordinator: { id: "atlas", role: "planner", source: "cloud" } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("coordinator.source");
  });
});
