import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // A hook or MCP server under test must not register the Claude session that runs the tests: its pushes would land there.
    env: { CLAUDE_CODE_MESSAGING_SOCKET: "", CLAUDE_CODE_MESSAGING_TOKEN: "" },
    alias: {
      typebox: new URL("./test/fixtures/typebox.ts", import.meta.url).pathname,
      "@opencode-ai/plugin": new URL("./test/fixtures/opencode-plugin.ts", import.meta.url).pathname,
    },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "dashboard/export-*.js", "dashboard/prose.js", "dashboard/usage-ways.js", "dashboard/handoff-text.js", "dashboard/map-tree.js", "dashboard/tree-talks.js", "dashboard/strands.js", "dashboard/roots.js", "dashboard/edge.js", "dashboard/waiting.js", "dashboard/answers.js", "dashboard/answer-press.js", "dashboard/pins.js", "dashboard/group-about.js", "dashboard/attach.js", "dashboard/attached.js", "dashboard/entire-reviews.js", "dashboard/entire-decisions.js", "dashboard/entire-memories.js", "dashboard/entire-agents.js", "dashboard/entire-line.js"],
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
});
