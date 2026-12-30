import { describe, expect, it } from "vitest";

import { newSquadSandbox, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { coordinatorInput as base } from "../helpers/manifest-fixtures.js";

describe("manifest sandbox.backend", () => {
  it("defaults to host runtime (sandbox disabled) with no backend", () => {
    const result = parseSquadManifest(base);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.sandbox).toEqual({ enabled: false });
      expect(result.manifest.sandbox.backend).toBeUndefined();
    }
  });

  it("accepts docker and openshell when sandbox is enabled", () => {
    for (const backend of ["docker", "openshell"]) {
      const result = parseSquadManifest({ ...base, sandbox: { enabled: true, backend } });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.manifest.sandbox.backend).toBe(backend);
    }
  });

  it("rejects any other backend", () => {
    expect(parseSquadManifest({ ...base, sandbox: { enabled: true, backend: "podman" } }).ok).toBe(false);
  });

  it.each(["docker", "openshell"] as const)("uses %s when named and honors an explicit opt-out", (backend) => {
    const requested = { backend };
    expect(parseSquadManifest({ ...base, sandbox: requested }))
      .toMatchObject({ ok: true, manifest: { sandbox: newSquadSandbox(requested) } });
    expect(parseSquadManifest({ ...base, sandbox: { ...requested, enabled: false } }))
      .toMatchObject({ ok: true, manifest: { sandbox: { enabled: false } } });
  });
});

describe("newSquadSandbox", () => {
  it("defaults to host runtime when neither choice nor enabled/backend is requested", () => {
    expect(newSquadSandbox()).toEqual({ enabled: false });
    expect(newSquadSandbox({})).toEqual({ enabled: false });
    expect(newSquadSandbox({ enabled: false, backend: "openshell" })).toEqual({ enabled: false });
  });

  it("honors explicit choice for off, docker, and openshell with scoped fields", () => {
    const policy = { presets: ["npm"] as const };
    expect(newSquadSandbox({ enabled: true, backend: "openshell" }, "off")).toEqual({ enabled: false });
    expect(newSquadSandbox({ image: "img:1", network: "bridge", openshellPolicy: { presets: [...policy.presets] } }, "docker")).toEqual({
      enabled: true,
      backend: "docker",
      image: "img:1",
      network: "bridge",
    });
    expect(newSquadSandbox({ image: "img:1", network: "bridge", openshellPolicy: { presets: [...policy.presets] } }, "openshell")).toEqual({
      enabled: true,
      backend: "openshell",
      openshellPolicy: { presets: ["npm"] },
    });
  });

  it("honors requested sandbox without forcing openshell when no choice is passed", () => {
    expect(newSquadSandbox({ enabled: true })).toEqual({ enabled: true });
    expect(newSquadSandbox({ enabled: true, image: "img:1" })).toEqual({ enabled: true, image: "img:1" });
    expect(newSquadSandbox({ backend: "docker", image: "img:1" })).toEqual({ enabled: true, backend: "docker", image: "img:1" });
    expect(newSquadSandbox({ enabled: true, backend: "openshell", openshellPolicy: { presets: ["github"] } })).toEqual({
      enabled: true,
      backend: "openshell",
      openshellPolicy: { presets: ["github"] },
    });
  });
});
