// A test fixture on local workerd: basicStrategy behind limited over the Durable Object limiter, in a real IMAP session.
import { DurableObject, env } from "cloudflare:workers";
import { imapObjects, imapWorker, limiterObject } from "@rafters/mail-cloudflare";
import { basicStrategy } from "../../../src/basic.ts";
import { countHashes } from "../../../src/contract.ts";
import { limited } from "../../../src/limited.ts";

// A clock a day ahead: no run reaches a window's end, so a count never resets mid-test (NFR-MAIL-004).
export const LoginLimiter = limiterObject(DurableObject, { now: () => Date.now() + 86_400_000 });
const limiterFor = (address) => env.LOGIN_LIMITER.get(env.LOGIN_LIMITER.idFromName(address));
const basic = basicStrategy(() => env.MAIL_LOGINS);
export const { ImapSession, ImapMailbox } = imapObjects(DurableObject, limited(limiterFor, basic));

const MESSAGE =
  "From: a@example.com\r\nTo: b@example.com\r\nSubject: fixture\r\nDate: Tue, 03 Nov 2026 12:00:00 +0000\r\nMessage-ID: <fixture@example.com>\r\nContent-Type: text/plain\r\n\r\nhello from the fixture\r\n";

/** A UUIDv7-shaped delivery id, since the mailbox's pull cursor reads its millisecond prefix. */
function deliveryId() {
  const t = Date.now().toString(16).padStart(12, "0");
  const r = [...crypto.getRandomValues(new Uint8Array(10))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${t.slice(0, 8)}-${t.slice(8)}-7${r.slice(0, 3)}-8${r.slice(3, 6)}-${r.slice(6, 18)}`;
}

async function seed(mailbox) {
  await env.MAIL_DB.exec(
    "CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, blob TEXT NOT NULL, mailbox TEXT NOT NULL, mail_from TEXT, rcpt_to TEXT NOT NULL, received_at TEXT NOT NULL, via TEXT NOT NULL, UNIQUE (blob, mailbox))",
  );
  await env.MAIL_BLOBS.put("fixture-blob", MESSAGE);
  await env.MAIL_DB.prepare(
    "INSERT OR IGNORE INTO deliveries (id, blob, mailbox, mail_from, rcpt_to, received_at, via) VALUES (?, 'fixture-blob', ?, 'a@example.com', 'b@example.com', ?, 'fixture')",
  )
    .bind(deliveryId(), mailbox, new Date().toISOString())
    .run();
}

/** basic, with a count of the logins that reached it. */
function counting() {
  const seen = { reached: 0 };
  const login = async (user, password, address) => {
    seen.reached += 1;
    return basic(user, password, address);
  };
  return { seen, login };
}

const fresh = () => `fixture-${crypto.randomUUID()}`;
const front = imapWorker();

export default {
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    const password = q.get("password") ?? "";
    if (url.pathname === "/fixture/race/wrong") {
      const address = fresh();
      const { seen, login } = counting();
      const guarded = limited(limiterFor, login);
      const { work } = await countHashes(() =>
        Promise.all(Array.from({ length: 50 }, () => guarded("alice", password, address))),
      );
      return Response.json({ reached: seen.reached, hashes: work });
    }
    if (url.pathname === "/fixture/race/mixed") {
      const address = fresh();
      const correct = counting();
      const wrong = counting();
      const right = limited(limiterFor, correct.login);
      const bad = limited(limiterFor, wrong.login);
      // Three loops of each kind, each awaiting its logins in turn, so the two kinds interleave.
      const loops = (count, attempt) =>
        Array.from({ length: 3 }, async () => {
          for (let i = 0; i < count / 3; i += 1) await attempt();
        });
      await Promise.all([
        ...loops(Number(q.get("correct")), () => right("alice", env.FIXTURE_PASSWORD, address)),
        ...loops(Number(q.get("wrong")), () => bad("alice", "not-the-password", address)),
      ]);
      return Response.json({
        correctReached: correct.seen.reached,
        wrongReached: wrong.seen.reached,
      });
    }
    if (url.pathname === "/fixture/burn") {
      const guarded = limited(limiterFor, basic);
      for (let i = 0; i < 10; i += 1) await guarded("alice", password, q.get("address") ?? "");
      return Response.json(true);
    }
    if (url.pathname === "/fixture/seed") {
      await seed(q.get("mailbox"));
      return Response.json(true);
    }
    return front.fetch(request, e);
  },
};
