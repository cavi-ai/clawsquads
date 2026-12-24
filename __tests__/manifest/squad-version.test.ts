import { describe, expect, it } from "vitest";

import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { bumpSquadVersion, isSquadVersionPart, SQUAD_VERSION_DEFAULT } from "../../src/manifest/squad-version.js";

const base = {
  schemaVersion: 1,
  id: "career",
  sharedDir: "/srv/squads/career/shared",
  privateRoot: "/srv/squads/career/private",
  coordinator: { id: "mira", role: "coordinator" },
  specialists: [{ id: "scout", domain: "search" }],
};

const errors = (input: unknown): string[] => {
  const parsed = parseSquadManifest(input);
  return parsed.ok ? [] : parsed.errors;
};

describe("a squad's version", () => {
  it("starts at 0.1.0 and is kept when the manifest names one", () => {
    const fresh = parseSquadManifest(base);
    expect(SQUAD_VERSION_DEFAULT).toBe("0.1.0");
    expect(fresh.ok && fresh.manifest.version).toBe("0.1.0");
    const named = parseSquadManifest({ ...base, version: "2.10.3" });
    expect(named.ok && named.manifest.version).toBe("2.10.3");
  });

  it("is three numbers", () => {
    for (const version of ["1.2", "1.2.3.4", "v1.2.3", "1.02.3", "1.2.x", "", 3]) {
      expect(errors({ ...base, version }).filter((error) => error.startsWith("version:"))).toHaveLength(1);
    }
    expect(errors({ ...base, version: "1.2" })).toEqual(['version: must be three numbers like "1.2.0"']);
  });

  it("is apart from the manifest's shape number", () => {
    const { schemaVersion: _shape, ...shapeless } = base;
    expect(errors(shapeless).filter((error) => error.startsWith("schemaVersion:"))).toHaveLength(1);
    expect(errors({ ...base, schemaVersion: 2 }).filter((error) => error.startsWith("schemaVersion:"))).toHaveLength(1);
    expect(errors({ ...base, schemaVersion: 1, version: "7.0.0" })).toEqual([]);
  });

  it("raises one part and starts the parts after it at 0", () => {
    expect(bumpSquadVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(bumpSquadVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(bumpSquadVersion("1.2.3", "major")).toBe("2.0.0");
    expect(bumpSquadVersion("0.9.9", "patch")).toBe("0.9.10");
    expect(bumpSquadVersion("0.9.9007199254740992", "patch")).toBe("0.9.9007199254740993");
    expect(() => bumpSquadVersion("1.2", "patch")).toThrow('"1.2" is not a version like "1.2.0"');
    expect(isSquadVersionPart("minor")).toBe(true);
    expect(isSquadVersionPart("build")).toBe(false);
  });
});
