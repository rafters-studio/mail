// The IMAP scenarios' fixture on local workerd (workerd/imap.feature): the real session and mailbox
// objects behind the real IMAP Worker, the receiving Worker behind a route, and routes that put mail
// where receiving would and read what the objects hold. Plain JavaScript, so the package's typecheck
// passes it by.
import { DurableObject, env } from "cloudflare:workers";
import { emailWorker, imapObjects, imapWorker } from "../../../src/index.ts";
import { evict } from "../fixture/unsafe.ts";

/** Anyone with the password gets in; the mailbox is the user's local part. */
const login = async (user, password) =>
  password === "correct horse" ? user.slice(0, user.indexOf("@")) : null;
const objects = imapObjects(DurableObject, login);

// Constructor runs are counted in D1, not in module scope (research 01a1ae1d: tests must not rely on
// module scope across eviction) and not in the session's own SQLite, which an ended session deletes.
const counted = (ctx) =>
  ctx.blockConcurrencyWhile(() =>
    env.MAIL_DB.batch([
      env.MAIL_DB.prepare(
        "CREATE TABLE IF NOT EXISTS fixture_ctor (k TEXT PRIMARY KEY, n INTEGER NOT NULL)",
      ),
      env.MAIL_DB.prepare(
        "INSERT INTO fixture_ctor (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1",
      ).bind(ctx.id.toString()),
    ]),
  );

export class ImapSession extends objects.ImapSession {
  #sql;
  constructor(ctx, e) {
    super(ctx, e);
    this.#sql = ctx.storage.sql;
    counted(ctx);
  }
  /** For the test alone: the rows this session has saved, each value as hex. */
  stored() {
    const made = [
      ...this.#sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'state'"),
    ];
    if (made.length === 0) return [];
    return [...this.#sql.exec("SELECT k, hex(v) AS v FROM state ORDER BY k")].map((row) => [
      row.k,
      row.v,
    ]);
  }
}

export class ImapMailbox extends objects.ImapMailbox {
  #sql;
  constructor(ctx, e) {
    super(ctx, e);
    this.#sql = ctx.storage.sql;
  }
  /** For the test alone: the sessions registered, whether a tell is owed, and the deliveries held. */
  holds() {
    const column = (sql) => [...this.#sql.exec(sql)].map((row) => String(row.v));
    return {
      sessions: column("SELECT name AS v FROM sessions"),
      owed: column("SELECT v FROM meta WHERE k = 'tell-owed'").length > 0,
      deliveries: column("SELECT delivery AS v FROM messages ORDER BY uid"),
    };
  }
}

const front = imapWorker();
const receiving = emailWorker();
const mailbox = (name) => env.IMAP_MAILBOX.get(env.IMAP_MAILBOX.idFromName(name));

export default {
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    if (url.pathname === "/fixture/d1") {
      const { sql, binds } = await request.json();
      const { results } = await env.MAIL_DB.prepare(sql)
        .bind(...binds)
        .all();
      return Response.json(results);
    }
    if (url.pathname === "/fixture/blob") {
      await env.MAIL_BLOBS.put(q.get("key"), await request.arrayBuffer());
      return Response.json(true);
    }
    if (url.pathname === "/fixture/receive") {
      // What Cloudflare Email Routing hands the receiving Worker, built from the request.
      const raw = await request.arrayBuffer();
      let rejected = null;
      await receiving.email(
        {
          from: q.get("from"),
          to: q.get("to"),
          raw: new Response(raw).body,
          rawSize: raw.byteLength,
          setReject: (reason) => {
            rejected = reason;
          },
        },
        e,
      );
      return Response.json({ rejected });
    }
    if (url.pathname === "/fixture/ping") {
      await mailbox(q.get("mailbox")).ping();
      return Response.json(true);
    }
    if (url.pathname === "/fixture/holds")
      return Response.json(await mailbox(q.get("mailbox")).holds());
    if (url.pathname === "/fixture/stats") {
      await env.MAIL_DB.exec(
        "CREATE TABLE IF NOT EXISTS fixture_ctor (k TEXT PRIMARY KEY, n INTEGER NOT NULL)",
      );
      const { results } = await env.MAIL_DB.prepare("SELECT k, n FROM fixture_ctor").all();
      return Response.json(Object.fromEntries(results.map((row) => [row.k, row.n])));
    }
    if (url.pathname === "/fixture/stored") {
      const sessions = env.IMAP_SESSION;
      return Response.json(await sessions.get(sessions.idFromString(q.get("id"))).stored());
    }
    if (url.pathname === "/fixture/evict") {
      const sessions = env.IMAP_SESSION;
      await evict(sessions.get(sessions.idFromString(q.get("id"))));
      return Response.json(true);
    }
    return front.fetch(request, e);
  },
};
