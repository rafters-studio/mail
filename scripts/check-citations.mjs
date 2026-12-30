// The code teaches how email works (NFR-MAIL-003): "Every source file SHALL begin with a comment naming
// its concept, the RFC section (or research) it implements, and that section's governing rule in one
// quoted sentence", and every function has a doc comment.
//
// Usage: node scripts/check-citations.mjs
// Exits 1 and names each violation, or 0 when every file and function has its comment.

import { readdirSync, readFileSync } from "node:fs";

const PACKAGES = new URL("../packages/", import.meta.url);

const TS = { opening: /^(\/\/.*\n)+/, joint: /\n\/\/ ?/g };
const SQL = { opening: /^(--.*\n)+/, joint: /\n-- ?/g };

// A function or constructor is documented when a doc comment ends on the line above it.
const FUNCTION = /([^\n]*)\n\s*((?:export )?(?:async )?function \w+)/g;
const CORE_FUNCTION = /([^\n]*)\n\s*((?:export )?function \w+|constructor)\(/g;

// Each package's folders, its function pattern, and the citation the form's file table gives each file.
// A package that is to be held to the rule is added here.
const TABLES = {
  // Forms 01a18fda, 01a19a5c, 01a19b46, 01a19ba8, 01a19d25 and 01a19de8, Where the code lives. A table
  // entry for a file core no longer has is not reported.
  core: {
    folders: [["src", ".ts", TS]],
    functions: CORE_FUNCTION,
    stale: false,
    citations: {
      "src/encoding/chars.ts": "RFC 5322 3.2.3",
      "src/encoding/never.ts": "form 01a18fda",
      "src/encoding/quoted-printable.ts": "RFC 2045 6.7",
      "src/encoding/base64.ts": "RFC 2045 6.8",
      "src/encoding/encoded-word.ts": "RFC 2047 2",
      "src/encoding/parameter.ts": "RFC 2231 3, 4",
      "src/encoding/fold.ts": "RFC 5322 2.2.3",
      "src/encoding/multipart.ts": "RFC 2046 5.1.1",
      "src/address/index.ts": "RFC 5322 3.4",
      "src/address/words.ts": "RFC 5322 3.4, 3.4.1",
      "src/message-id/index.ts": "RFC 5322 3.6.4",
      "src/message-id/uuidv7.ts": "RFC 9562 5.7",
      "src/date/format.ts": "RFC 5322 3.3",
      "src/document/index.ts": "research 01a194af",
      "src/document/render.ts": "research 01a194af",
      "src/message/write.ts": "RFC 5322 3.6, RFC 2046 5.1.4",
      "src/message/parent.ts": "research 01a194af",
      "src/message/reply.ts": "RFC 5322 3.6.4",
      "src/message/forward.ts": "RFC 2046 5.2.1",
      "src/message/index.ts": "form 01a18fda",
      "src/receive/recipient.ts": "RFC 5321 2.4",
      "src/receive/directory.ts": "RFC 5321 4.5.1",
      "src/receive/digest.ts": "FIPS 180-4",
      "src/receive/index.ts": "RFC 5321 4.5.5",
      "src/masked/words.ts": "EFF short wordlist 1",
      "src/masked/index.ts": "RFC 5322 3.4.1",
      "src/read/lexer.ts": "RFC 5322 3.2",
      "src/read/fields.ts": "RFC 5322 2.2.3",
      "src/read/address.ts": "RFC 5322 4.4",
      "src/read/message-id.ts": "RFC 5322 3.6.4",
      "src/read/date.ts": "RFC 5322 3.3",
      "src/read/mime.ts": "RFC 2046 5.1.1",
      "src/read/decode.ts": "RFC 2045 6.1",
      "src/read/index.ts": "RFC 5322 3.6",
      "src/imap/reader.ts": "RFC 3501 2.2",
      "src/imap/format.ts": "RFC 3501 4.5",
      "src/imap/sequence.ts": "RFC 3501 2.3.1.2",
      "src/imap/snapshot.ts": "RFC 3501 2.3.1.2",
      "src/imap/fetch.ts": "RFC 3501 6.4.5",
      "src/imap/search.ts": "RFC 3501 6.4.4",
      "src/imap/session.ts": "RFC 3501 3",
      "src/imap/index.ts": "RFC 3501 2.1",
      "src/send/connection.ts": "RFC 5321 4.5.3.2",
      "src/send/smtp.ts": "RFC 5321 4.5.2, RFC 6409",
      "src/send/events.ts": "form 01a19d25",
      "src/send/index.ts": "RFC 1047",
      "src/send/unsafe.ts": "form 01a19d25",
      "src/submit/reader.ts": "RFC 5321 4.1.1",
      "src/submit/message.ts": "RFC 6409 8",
      "src/submit/session.ts": "RFC 5321 4.1.4",
      "src/submit/notice.ts": "RFC 5321 6.1",
      "src/submit/index.ts": "RFC 6409",
    },
  },
  // Forms 01a19a5c, 01a19d25, 01a19daa and 01a19de8, Where the code lives.
  cloudflare: {
    folders: [
      ["src", ".ts", TS],
      ["migrations", ".sql", SQL],
    ],
    functions: FUNCTION,
    stale: true,
    citations: {
      "src/r2.ts": "Cloudflare R2 Workers API",
      "src/keys.ts": "RFC 2104",
      "src/d1.ts": "Cloudflare D1 Workers API",
      "src/worker.ts": "Cloudflare Email Workers runtime API",
      "src/index.ts": "form 01a19a5c",
      "migrations/0001_receiving.sql": "RFC 5321 4.5.1",
      "src/binding.ts": "Cloudflare send-email docs",
      "src/socket.ts": "Cloudflare TCP sockets docs",
      "src/events.ts": "Cloudflare event-subscriptions docs",
      "src/send-log.ts": "RFC 1047",
      "src/sending-worker.ts": "Cloudflare Queues docs",
      "migrations/0002_sending.sql": "RFC 1047",
      "src/octets.ts": "form 01a19daa",
      "src/imap-objects.ts": "Cloudflare Durable Objects hibernation docs",
      "src/imap-worker.ts": "Cloudflare WebSockets docs",
      "src/submit-object.ts": "Cloudflare Durable Objects hibernation docs",
      "migrations/0004_sent.sql": "RFC 6409 8",
    },
  },
  // Form 01a19d25, Where the code lives.
  resend: {
    folders: [["src", ".ts", TS]],
    functions: FUNCTION,
    stale: true,
    citations: {
      "src/smtp.ts": "Resend SMTP docs",
      "src/webhook.ts": "Svix manual verification",
      "src/index.ts": "form 01a19d25",
    },
  },
};

const violations = [];
let count = 0;

for (const [name, { folders, functions, stale, citations }] of Object.entries(TABLES)) {
  const root = new URL(`${name}/`, PACKAGES);
  const present = [];
  for (const [folder, extension, comment] of folders) {
    const found = readdirSync(new URL(folder, root), { recursive: true, encoding: "utf8" });
    for (const file of found.filter((f) => f.endsWith(extension)).map((f) => `${folder}/${f}`)) {
      present.push(file);
      const path = `packages/${name}/${file}`;
      const source = readFileSync(new URL(file, root), "utf8");
      const opening = (source.match(comment.opening)?.[0] ?? "").replace(comment.joint, " ");
      const cited = citations[file];
      if (cited === undefined) {
        violations.push(`${path}: not in the table`);
      } else {
        if (!opening.includes(cited))
          violations.push(`${path}: the opening comment lacks ${cited}`);
        if (!/"[^"]{20,}"/.test(opening))
          violations.push(`${path}: the opening comment quotes no rule`);
      }
      // The function rule is for TypeScript; a migration has none.
      if (extension !== ".ts") continue;
      for (const [, before, declaration] of source.matchAll(functions)) {
        if (!before.trim().endsWith("*/"))
          violations.push(`${path}: ${declaration} has no doc comment`);
      }
    }
  }
  count += present.length;
  if (!stale) continue;
  for (const file of Object.keys(citations).filter((f) => !present.includes(f))) {
    violations.push(`packages/${name}/${file}: in the table, not in the package`);
  }
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  console.error(`citations: ${violations.length} violation(s)`);
  process.exit(1);
}
console.log(`citations: ok (${Object.keys(TABLES).length} packages, ${count} source files)`);
