// Logs carry opaque ids only (FR-MAIL-054-c1): the console calls under packages/*/src are exactly the
// ones listed here, each with one argument, and the word console appears nowhere else in those files.
// A command's bin.ts is left out: what it prints to the operator who ran it is its output, not a log.
// A new or changed log line is added here, where its argument is read for a Message-ID, address,
// subject, hold key or raw error.
//
// Usage: node scripts/check-logs.mjs
// Exits 1 and names each violation, or 0 when the calls are exactly the listed ones.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;

// The argument of each console.error call, as the source writes it; a call made twice is listed twice.
const CALLS = {
  "packages/cloudflare/src/imap-objects.ts": [
    "`imap session: forget failed: ${errorName(error)}`",
    "`imap session: failed: ${errorName(error)}`",
    "`imap mailbox: skipped delivery ${id}: ${reason}`",
    "`imap mailbox: delivery ${row.id} waits for storage: ${errorName(error)}`",
    "`imap mailbox: delivery ${row.id}: ${errorName(error)}`",
    "`imap mailbox: telling ${names[i]} failed: ${errorName(result.reason)}`",
    "`imap mailbox: revoking ${target.name} failed: ${errorName(result?.reason)}`",
    "`imap mailbox: pull failed: ${errorName(error)}`",
    "`imap mailbox: erase failed: ${errorName(error)}`",
  ],
  "packages/cloudflare/src/sending-worker.ts": [
    "message",
    "`sending: ${mailboxes} mailboxes used the id in event ${event.eventId}`",
  ],
  "packages/cloudflare/src/submit-object.ts": [
    "`submit: not kept: ${errorName(error)}`",
    "`submit session: forget failed: ${errorName(error)}`",
    "`submit session: failed: ${errorName(error)}`",
  ],
  "packages/cloudflare/src/worker.ts": [
    "`imap ping failed for mailbox ${mailbox}: ${errorName(error)}`",
  ],
  "packages/core/src/submit/session.ts": [
    '`submit: no notice: ${error instanceof Error ? error.name : "unknown"}`',
  ],
};

/** A pattern for one listed call, however the formatter has broken its line, and not one after `//`. */
function call(argument) {
  const literal = argument.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!//[^\\n]*)console\\.error\\(\\s*${literal}\\s*,?\\s*\\)`);
}

const sources = readdirSync(join(ROOT, "packages"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(ROOT, "packages", entry.name, "src"))
  .filter((dir) => existsSync(dir))
  .flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name) && entry.name !== "bin.ts")
  .map((entry) => join(entry.parentPath, entry.name));

const violations = [];
const seen = new Set();
let count = 0;

for (const source of sources) {
  const file = relative(ROOT, source);
  seen.add(file);
  let text = readFileSync(source, "utf8");
  for (const argument of CALLS[file] ?? []) {
    const found = call(argument).exec(text);
    // In a block comment, when the last one opened before the call is still open there.
    const commented =
      found !== null && text.lastIndexOf("/*", found.index) > text.lastIndexOf("*/", found.index);
    if (found === null || commented) {
      violations.push(`${file}: the listed call console.error(${argument}) is not there`);
      continue;
    }
    count += 1;
    // Blanked, keeping its line breaks, so what is left keeps its line numbers.
    const blank = found[0].replace(/[^\n]/g, " ");
    text = text.slice(0, found.index) + blank + text.slice(found.index + found[0].length);
  }
  text.split("\n").forEach((line, i) => {
    if (/\bconsole\b/.test(line)) violations.push(`${file}:${i + 1}: console, not a listed call`);
  });
}

for (const file of Object.keys(CALLS).filter((f) => !seen.has(f))) {
  violations.push(`${file}: has listed calls, and is not there`);
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  console.error(`logs: ${violations.length} violation(s)`);
  process.exit(1);
}
console.log(`logs: ok (${count} console calls in ${sources.length} source files)`);
