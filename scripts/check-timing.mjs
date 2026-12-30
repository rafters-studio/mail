// Tests control time and never measure it (NFR-MAIL-004, research 01a1ae1d): no test passes or fails on
// how long something took. A test file may not read a measuring clock, subtract from the wall clock or
// wait a set time without one of three no-timing: markers, and may not fake the clock at all; a
// benchmark asserts nothing; and workerd's unsafe module stays in tests.
//
// Usage: node scripts/check-timing.mjs
// Exits 1 and names each violation, or 0 when no line breaks the rule.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Reads of a measuring clock, arithmetic on the wall clock, and waits of a set time. */
const TIMING = [
  /performance\.now\(/,
  /process\.hrtime/,
  /perf_counter(_ns)?\(/,
  /time\.monotonic(_ns)?\(/,
  /\btime_ns\(/,
  /datetime\.now\(/,
  /(Date\.now\(\)|time\.time\(\)|new Date\(\))\s*-|-\s*(Date\.now\(\)|time\.time\(\)|new Date\(\))/,
  /\bsetTimeout\(/,
  /\bsetInterval\(/,
  /AbortSignal\.timeout\(/,
  /scheduler\.wait\(/,
  /timers\/promises/,
  /time\.sleep\(/,
  /asyncio\.sleep\(/,
  /threading\.Timer\(/,
  /vi\.waitFor\(/,
  /vi\.waitUntil\(/,
];
/** NFR-MAIL-004-c5: fake timers, and anything else that patches the runtime's clock. */
const FAKE =
  /\bvi\.(useFakeTimers|useRealTimers|setSystemTime|advanceTimers\w*|runAllTimers\w*|runOnlyPendingTimers\w*|getTimerCount|getMockedSystemTime|isFakeTimers)\b|\bmock\.timers\b|\bfreezegun\b|\btime_machine\b/;
/** The three reasons a line may read a clock or wait, and no other (NFR-MAIL-004). */
const REASONS = ["hang guard", "event wait", "recorded, never asserted"];
const ASSERTS = /\bcriterion\(|\bexpect\(|\bassert\b/;
const TESTS = /^packages\/[^/]+\/tests\/.+\.(ts|tsx|mts|js|mjs|cjs|jsx|py)$/;
const IN_TESTS = /^packages\/[^/]+\/tests\//;
const SOURCE = /^packages\/[^/]+\/src\//;
const CONFIG = /(^|\/)wrangler\.(jsonc|json|toml)$/;

/** Each line's code with its comments blanked, so a line number stays a line number. */
function code(text, hash) {
  const out = [];
  let block = false;
  for (const line of text.split("\n")) {
    let kept = "";
    for (let i = 0; i < line.length; i += 1) {
      if (block) {
        if (line.startsWith("*/", i)) {
          block = false;
          i += 1;
        }
        continue;
      }
      if (!hash && line.startsWith("/*", i)) {
        block = true;
        i += 1;
        continue;
      }
      if ((!hash && line.startsWith("//", i)) || (hash && line[i] === "#")) break;
      kept += line[i];
    }
    out.push(kept);
  }
  return out;
}

/** NFR-MAIL-004-c1 for a test file, and -c2 for a benchmark: the lines it names. */
function scanTest(file, text) {
  const raw = text.split("\n");
  const kept = code(text, file.endsWith(".py"));
  const found = [];
  raw.forEach((whole, i) => {
    const line = kept[i] ?? "";
    if (file.endsWith(".bench.ts")) {
      if (ASSERTS.test(line)) found.push({ line: i + 1, why: "a benchmark asserts" });
      return;
    }
    const reason = /no-timing:\s*(.*)$/.exec(whole)?.[1]?.trim();
    if (reason !== undefined && !REASONS.some((r) => reason.startsWith(r))) {
      found.push({ line: i + 1, why: `"${reason}" is not a listed reason` });
    } else if (reason === undefined && TIMING.some((pattern) => pattern.test(line))) {
      found.push({ line: i + 1, why: "reads a clock or waits a set time" });
    }
  });
  return found;
}

/** NFR-MAIL-004-c5 for any test file: each line whose code fakes the clock, whatever its marker. */
function scanFake(file, text) {
  return code(text, file.endsWith(".py")).flatMap((line, i) =>
    FAKE.test(line) ? [{ line: i + 1, why: "fakes the clock" }] : [],
  );
}

/** NFR-MAIL-004-c3 for a source file or a wrangler configuration outside tests: the lines it names. */
function scanUnsafe(file, text) {
  const found = [];
  code(text, file.endsWith(".toml")).forEach((line, i) => {
    const source = SOURCE.test(file) && line.includes("workerd") && line.includes("unsafe");
    if (line.includes("unsafe_module") || source)
      found.push({ line: i + 1, why: "reaches workerd's unsafe module" });
  });
  return found;
}

// The files git tracks, less any deleted and not yet staged.
const list = (...flags) =>
  execFileSync("git", ["ls-files", ...flags], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => file !== "");
const deleted = new Set(list("--deleted"));
const tracked = list().filter((file) => !deleted.has(file));

const violations = [];
const scanned = (files, scan) => {
  for (const file of files) {
    for (const { line, why } of scan(file, readFileSync(`${ROOT}${file}`, "utf8"))) {
      violations.push(`${file}:${line}: ${why}`);
    }
  }
};

const tests = tracked.filter((file) => TESTS.test(file));
const others = tracked.filter(
  (file) => SOURCE.test(file) || (CONFIG.test(file) && !IN_TESTS.test(file)),
);
scanned(tests, scanTest);
scanned(tests, scanFake);
scanned(others, scanUnsafe);

if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  console.error(`timing: ${violations.length} violation(s)`);
  process.exit(1);
}
console.log(`timing: ok (${tests.length} test files, ${others.length} source and config files)`);
