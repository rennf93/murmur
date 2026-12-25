import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    alias: {
      typebox: new URL("./test/fixtures/typebox.ts", import.meta.url).pathname,
      "@opencode-ai/plugin": new URL("./test/fixtures/opencode-plugin.ts", import.meta.url).pathname,
    },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "dashboard/export-*.js", "dashboard/prose.js", "dashboard/usage-ways.js"],
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
});
