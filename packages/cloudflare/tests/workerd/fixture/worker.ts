// A test fixture on local workerd: the real objects, with what a test needs to name, mark and count them.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import { imapObjects, imapWorker, submitObject } from "../../../src/index.ts";
import { evict } from "./unsafe.ts";

const login = async (user, password) => {
  const row = await env.FIXTURE_LOGINS.get(user, "json");
  return row !== null && row.password === password ? row.mailbox : null;
};
const objects = imapObjects(DurableObject, login);
const Submit = submitObject(
  DurableObject,
  (from, to, raw) => new EmailMessage(from, to, raw),
  login,
);
// Counts are kept in D1, not in module scope (research 01a1ae1d: tests must not rely on module scope
// across eviction) and not in the session's own SQLite, which a revoked session deletes.
const count = (key) =>
  env.MAIL_DB.batch([
    env.MAIL_DB.prepare(
      "CREATE TABLE IF NOT EXISTS fixture_count (k TEXT PRIMARY KEY, n INTEGER NOT NULL)",
    ),
    env.MAIL_DB.prepare(
      "INSERT INTO fixture_count (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1",
    ).bind(key),
  ]);
/** A constructor run, so the test can name each session object and evict it. */
const constructed = (kind, ctx) =>
  ctx.blockConcurrencyWhile(() => count(`${kind}:${ctx.id.toString()}`));
/** What the test marked: a mailbox that rejects registrations, or a session that never answers. */
const marked = async (key) => (await env.FIXTURE_LOGINS.get(key)) !== null;

export class ImapSession extends objects.ImapSession {
  #id;
  constructor(ctx, e) {
    super(ctx, e);
    this.#id = ctx.id.toString();
    constructed("imap", ctx);
  }
  /** A session marked silent counts the revoke that reached it and never answers. */
  async revoked() {
    if (!(await marked(`silent:${this.#id}`))) return super.revoked();
    await count(`told:${this.#id}`);
    return new Promise(() => {});
  }
}
export class SubmitSession extends Submit {
  constructor(ctx, e) {
    // The binding counts each message it is handed, so the test can see that none was.
    const EMAIL = {
      send: async (message) => {
        await count("handed");
        return e.EMAIL.send(message);
      },
    };
    super(ctx, { ...e, EMAIL });
    constructed("submit", ctx);
  }
}
export class ImapMailbox extends objects.ImapMailbox {
  #id;
  constructor(ctx, e) {
    super(ctx, e);
    this.#id = ctx.id.toString();
  }
  async #refuse() {
    if (await marked(`reject:${this.#id}`)) throw new Error("fixture: registration rejected");
  }
  async register(session) {
    await this.#refuse();
    return super.register(session);
  }
  async registerSubmission(session) {
    await this.#refuse();
    return super.registerSubmission(session);
  }
}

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

/** One delivery recorded for a mailbox, as receiving records it. */
async function seed(mailbox) {
  await env.MAIL_BLOBS.put("fixture-blob", MESSAGE);
  await env.MAIL_DB.prepare(
    "INSERT OR IGNORE INTO deliveries (id, blob, mailbox, mail_from, rcpt_to, received_at, via) VALUES (?, 'fixture-blob', ?, 'a@example.com', 'b@example.com', ?, 'fixture')",
  )
    .bind(deliveryId(), mailbox, new Date().toISOString())
    .run();
}

const front = imapWorker();
const mailbox = (name) => env.IMAP_MAILBOX.get(env.IMAP_MAILBOX.idFromName(name));

export default {
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    if (url.pathname === "/fixture/put") {
      await env.FIXTURE_LOGINS.put(
        q.get("user"),
        JSON.stringify({ password: q.get("password"), mailbox: q.get("mailbox") }),
      );
      // The delivery log a mailbox pulls from, the directory row a submission's MAIL FROM is checked
      // against, and the send log, without which no message could reach the binding.
      const [local, domain] = q.get("user").split("@");
      await env.MAIL_DB.batch([
        env.MAIL_DB.prepare(
          "CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, blob TEXT NOT NULL, mailbox TEXT NOT NULL, mail_from TEXT, rcpt_to TEXT NOT NULL, received_at TEXT NOT NULL, via TEXT NOT NULL, UNIQUE (blob, mailbox))",
        ),
        env.MAIL_DB.prepare(
          "CREATE TABLE IF NOT EXISTS addresses (local TEXT NOT NULL, domain TEXT NOT NULL, mailbox TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, mask_shown TEXT, mask_label TEXT, mask_created_at TEXT, PRIMARY KEY (local, domain))",
        ),
        env.MAIL_DB.prepare(
          "CREATE TABLE IF NOT EXISTS submissions (hold_key TEXT PRIMARY KEY, mailbox TEXT NOT NULL, message_id TEXT NOT NULL, subject TEXT NOT NULL, blob TEXT NOT NULL, created_at TEXT NOT NULL)",
        ),
        env.MAIL_DB.prepare(
          "CREATE TABLE IF NOT EXISTS sends (message_id TEXT NOT NULL, recipient TEXT NOT NULL, mail_from TEXT NOT NULL, provider TEXT NOT NULL, state TEXT NOT NULL, final INTEGER, stage TEXT, code INTEGER, text TEXT, provider_id TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (message_id, recipient))",
        ),
        env.MAIL_DB.prepare(
          "INSERT OR IGNORE INTO addresses (local, domain, mailbox) VALUES (?, ?, ?)",
        ).bind(local, domain, q.get("mailbox")),
      ]);
      return Response.json(true);
    }
    if (url.pathname === "/fixture/arrive") {
      await seed(q.get("mailbox"));
      await mailbox(q.get("mailbox")).ping();
      return Response.json(true);
    }
    if (url.pathname === "/fixture/mark") {
      const id = q.has("mailbox") ? env.IMAP_MAILBOX.idFromName(q.get("mailbox")) : q.get("id");
      await env.FIXTURE_LOGINS.put(`${q.get("as")}:${id.toString()}`, "1");
      return Response.json(true);
    }
    if (url.pathname === "/fixture/stats") {
      await env.MAIL_DB.exec(
        "CREATE TABLE IF NOT EXISTS fixture_count (k TEXT PRIMARY KEY, n INTEGER NOT NULL)",
      );
      const { results } = await env.MAIL_DB.prepare("SELECT k, n FROM fixture_count").all();
      return Response.json(Object.fromEntries(results.map((row) => [row.k, row.n])));
    }
    if (url.pathname === "/fixture/revoke")
      return Response.json(await mailbox(q.get("mailbox")).revoke());
    if (url.pathname === "/fixture/evict") {
      const namespace = q.get("kind") === "submit" ? env.SUBMIT_SESSION : env.IMAP_SESSION;
      await evict(namespace.get(namespace.idFromString(q.get("id"))));
      return Response.json(true);
    }
    return front.fetch(request, e);
  },
};
