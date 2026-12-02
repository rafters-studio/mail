import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/app-password.ts", "src/login.ts", "src/limited.ts", "src/contract.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  outDir: "dist",
});
