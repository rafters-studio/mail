import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    // NFR-MAIL-002: the unit tests and scenarios together reach every line and branch of src.
    // The template plugin's steps are among them (FR-MAIL-014 writes its content).
    include: ["tests/**/*.test.ts", "tests/**/*.steps.ts", "../react-email/tests/render.steps.ts"],
    coverage: {
      enabled: true,
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/encoding/never.ts"],
      thresholds: { lines: 100, branches: 100 },
    },
  },
});
