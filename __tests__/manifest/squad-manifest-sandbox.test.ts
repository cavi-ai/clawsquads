import { describe, expect, it } from "vitest";

import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { coordinatorInput as base } from "../helpers/manifest-fixtures.js";

describe("manifest sandbox.backend", () => {
  it("accepts docker and openshell", () => {
    for (const backend of ["docker", "openshell"]) {
      const result = parseSquadManifest({ ...base, sandbox: { enabled: true, backend } });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.manifest.sandbox.backend).toBe(backend);
    }
  });

  it("is absent when the manifest names none", () => {
    const result = parseSquadManifest(base);
    expect(result.ok && result.manifest.sandbox.backend).toBeUndefined();
  });

  it("rejects any other backend", () => {
    expect(parseSquadManifest({ ...base, sandbox: { enabled: true, backend: "podman" } }).ok).toBe(false);
  });
});
