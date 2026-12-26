import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["__tests__/helpers/state-dir.ts"],
    include: ["__tests__/**/*.test.ts", "evals/**/*.test.ts"],
  },
});
