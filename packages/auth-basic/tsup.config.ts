import { defineConfig } from "tsup";

export default defineConfig({
  entry: [
    "src/basic.ts",
    "src/login.ts",
    "src/limited.ts",
    "src/contract.ts",
    "src/generate.ts",
    "src/bin.ts",
  ],
  format: ["esm"],
  dts: true,
  clean: true,
  outDir: "dist",
  external: ["zod"],
});
