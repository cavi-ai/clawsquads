import { describe, expect, it } from "vitest";

import { configGet } from "../../src/host/catalog/host-catalog.js";

const configPath = "plugins.entries.knowledge.config.stores";
const notice = "[plugins] loaded {knowledge}\n";

describe("configGet", () => {
  it.each([
    { value: { "squad-garden": { agents: ["lead"] } } },
    { value: ["lead", "builder"] },
    { value: "knowledge" },
    { value: null },
  ])("reads $value after a notice containing braces", async ({ value }) => {
    const stdout = notice + JSON.stringify(value, null, 2);
    await expect(configGet(async () => ({ code: 0, stdout, stderr: "" }), configPath)).resolves.toEqual(value);
  });

  it("recognizes an unset path after a notice containing braces", async () => {
    const stdout = notice + JSON.stringify({
      ok: false,
      error: { message: `Config path is valid but unset: ${configPath}.` },
    }, null, 2);
    await expect(configGet(async () => ({ code: 1, stdout, stderr: "" }), configPath)).resolves.toBeUndefined();
  });

  it("rejects a truncated JSON document that ends in a scalar", async () => {
    const stdout = notice + "{\nnull";
    await expect(configGet(async () => ({ code: 0, stdout, stderr: "" }), configPath)).rejects.toThrow("returned no JSON");
  });
});
