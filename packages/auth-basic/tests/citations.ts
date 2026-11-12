// The code teaches how email works (NFR-MAIL-003): packages/auth-basic's citations and its own check, which packages/core/tests/teaching.steps.ts runs.
import { readdirSync, readFileSync } from "node:fs";
import type { Teaching } from "../../core/tests/teaching.ts";

const SRC = new URL("../src/", import.meta.url);

// The citation #181 gives each file.
const CITATIONS: Record<string, string> = {
  "login.ts": "research 01a1a4c4",
  "basic.ts": "research 01a1a4c4",
  "limited.ts": "research 01a1a4c4",
  "contract.ts": "research 01a1a4c4",
  "generate.ts": "reflection 01a1a48e",
};

/** Every source file, as a path relative to src/, but bin.ts, whose first line is a hashbang. */
function sources(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts") && f !== "bin.ts",
  );
}

/** packages/auth-basic's teaching check, as packages/resend's runs it. */
export const teaching: Teaching = {
  name: "auth-basic",
  openings: () =>
    sources().flatMap((file) => {
      const source = readFileSync(new URL(file, SRC), "utf8");
      const opening = (source.match(/^(\/\/.*\n)+/)?.[0] ?? "").replace(/\n\/\/ ?/g, " ");
      const cited = CITATIONS[file];
      if (cited === undefined) return [`${file}: not in the table`];
      const wrong: string[] = [];
      if (!opening.includes(cited)) wrong.push(`${file}: the opening comment lacks ${cited}`);
      if (!/"[^"]{20,}"/.test(opening)) wrong.push(`${file}: the opening comment quotes no rule`);
      return wrong;
    }),
  stale: () =>
    Object.keys(CITATIONS)
      .filter((file) => !sources().includes(file))
      .map((file) => `${file}: in the table, not in src`),
  undocumented: () =>
    sources().flatMap((file) => {
      const source = readFileSync(new URL(file, SRC), "utf8");
      // A function is documented when a doc comment ends on the line above it.
      return [...source.matchAll(/([^\n]*)\n\s*((?:export )?(?:async )?function \w+)/g)]
        .filter(([, before]) => !(before?.trim() ?? "").endsWith("*/"))
        .map(([, , declaration]) => `${file}: ${declaration}`);
    }),
};
