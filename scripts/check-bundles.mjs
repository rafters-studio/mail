// Each part loads alone (NFR-MAIL-001): each subpath of core, bundled alone, takes in no file of a part
// it does not use, and core, cloudflare and resend depend on nothing that would let one load a
// template plugin.
//
// Usage: node scripts/check-bundles.mjs
// Exits 1 and names each violation, or 0 when every part loads alone.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const CORE = new URL("../packages/core/", import.meta.url);
// esbuild is core's dependency, so it is resolved from core.
const { build } = createRequire(new URL("package.json", CORE))("esbuild");

// What each entry may load when bundled alone: a path ending in "/" is a folder, any other one file.
const MAY_LOAD = {
  "src/address/index.ts": ["src/address/", "src/encoding/"],
  "src/message-id/index.ts": ["src/message-id/", "src/encoding/"],
  "src/document/index.ts": ["src/document/", "src/encoding/"],
  "src/date/format.ts": ["src/date/", "src/encoding/"],
  "src/receive/index.ts": ["src/receive/", "src/message-id/uuidv7.ts"],
  "src/masked/index.ts": ["src/masked/", "src/receive/recipient.ts"],
  "src/read/index.ts": ["src/read/"],
  "src/imap/index.ts": ["src/imap/", "src/read/"],
  "src/send/index.ts": ["src/send/"],
  "src/submit/index.ts": [
    "src/submit/",
    "src/read/",
    "src/message/",
    "src/address/",
    "src/document/",
    "src/encoding/",
    "src/date/",
    "src/message-id/",
    "src/receive/digest.ts",
    "src/receive/recipient.ts",
    "src/send/unsafe.ts",
  ],
};

// The run-time dependencies of each package, exactly.
const DEPENDENCIES = {
  core: ["zod"],
  cloudflare: ["@rafters/mail", "zod"],
  resend: ["@rafters/mail", "zod"],
};

const violations = [];

for (const [entry, allowed] of Object.entries(MAY_LOAD)) {
  const result = await build({
    absWorkingDir: fileURLToPath(CORE),
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "neutral",
    metafile: true,
    write: false,
    external: ["zod"],
  });
  const files = Object.keys(result.metafile.inputs);
  if (!files.includes(entry)) violations.push(`packages/core/${entry}: not among its own inputs`);
  for (const file of files) {
    const fits = allowed.some((path) =>
      path.endsWith("/") ? file.startsWith(path) : file === path,
    );
    if (!fits) violations.push(`packages/core/${entry}: loads ${file}`);
  }
}

for (const [name, expected] of Object.entries(DEPENDENCIES)) {
  const manifest = new URL(`../${name}/package.json`, CORE);
  const found = Object.keys(JSON.parse(readFileSync(manifest, "utf8")).dependencies ?? {}).sort();
  if (found.join() !== expected.join()) {
    violations.push(
      `packages/${name}/package.json: dependencies are [${found.join(", ")}], not [${expected.join(", ")}]`,
    );
  }
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  console.error(`bundles: ${violations.length} violation(s)`);
  process.exit(1);
}
console.log(
  `bundles: ok (${Object.keys(MAY_LOAD).length} entries, ${Object.keys(DEPENDENCIES).length} manifests)`,
);
