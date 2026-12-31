import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    // The template plugin's steps run here too (FR-MAIL-014 writes its content).
    include: ["tests/**/*.test.ts", "tests/**/*.steps.ts", "../react-email/tests/render.steps.ts"],
    coverage: {
      enabled: true,
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/encoding/never.ts"],
    },
  },
});
