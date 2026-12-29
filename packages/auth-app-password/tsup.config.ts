import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/app-password.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  outDir: "dist",
});
