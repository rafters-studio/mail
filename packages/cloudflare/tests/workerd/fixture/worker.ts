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

export class ImapSession extends objects.ImapSession {
  #id;
  constructor(ctx, e) {
    super(ctx, e);
    this.#id = ctx.id.toString();
    constructed("imap", ctx);
  }
  /** A session marked silent counts the revoke that reached it and never answers. */
  async revoked() {
    if ((await env.FIXTURE_LOGINS.get(`silent:${this.#id}`)) === null) return super.revoked();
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
export const { ImapMailbox } = objects;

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
    if (url.pathname === "/fixture/stats") {
      await env.MAIL_DB.exec(
        "CREATE TABLE IF NOT EXISTS fixture_count (k TEXT PRIMARY KEY, n INTEGER NOT NULL)",
      );
      const { results } = await env.MAIL_DB.prepare("SELECT k, n FROM fixture_count").all();
      return Response.json(Object.fromEntries(results.map((row) => [row.k, row.n])));
    }
    if (url.pathname === "/fixture/revoke")
      return Response.json(await mailbox(q.get("mailbox")).revoke());
    if (url.pathname === "/fixture/silence") {
      await env.FIXTURE_LOGINS.put(`silent:${q.get("id")}`, "1");
      return Response.json(true);
    }
    if (url.pathname === "/fixture/evict") {
      const namespace = q.get("kind") === "submit" ? env.SUBMIT_SESSION : env.IMAP_SESSION;
      await evict(namespace.get(namespace.idFromString(q.get("id"))));
      return Response.json(true);
    }
    return front.fetch(request, e);
  },
};
