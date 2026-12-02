import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    // NFR-MAIL-002: the unit tests and scenarios together reach every line and branch of src.
    include: ["tests/**/*.test.ts", "tests/**/*.steps.ts"],
    coverage: {
      enabled: true,
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/bin.ts"],
      thresholds: { lines: 100, branches: 100 },
    },
  },
});
