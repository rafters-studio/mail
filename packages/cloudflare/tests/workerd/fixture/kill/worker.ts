// The kill test's Worker (FR-MAIL-053-c13): the real mailbox object on local workerd, with routes
// kill.py reads through. It is never deployed.
import { DurableObject } from "cloudflare:workers";
import { uuidv7 } from "@rafters/mail/message-id";
import { blobKey, imapObjects, r2Blobs } from "../../../../src/index.ts";

const objects = imapObjects(DurableObject, async () => null);
export const ImapSession = objects.ImapSession;
export class ImapMailbox extends objects.ImapMailbox {
  #sql;
  constructor(ctx, env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
  }
  /** Marks these deleted, as a mail app does before it expunges. */
  async mark(uids) {
    this.#sql.exec(
      "UPDATE messages SET flags = ? WHERE uid IN (SELECT value FROM json_each(?))",
      JSON.stringify(["\\Deleted"]),
      JSON.stringify(uids),
    );
  }
  async erased() {
    const [row] = this.#sql.exec("SELECT COUNT(*) AS n FROM messages WHERE erased = 1");
    return Number(row["n"]);
  }
}

const json = (value) => Response.json(value);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const box = url.searchParams.get("box");
    const mailbox = () => env.IMAP_MAILBOX.get(env.IMAP_MAILBOX.idFromName(box));
    if (url.pathname === "/up") return new Response("up");
    if (url.pathname === "/mailbox") {
      await env.MAIL_DB.prepare("INSERT OR IGNORE INTO mailboxes (id) VALUES (?)").bind(box).run();
      return json({ ok: true });
    }
    if (url.pathname === "/seed") {
      const from = Number(url.searchParams.get("from"));
      const n = Number(url.searchParams.get("n"));
      const blobs = r2Blobs(env.MAIL_BLOBS);
      const base = Date.now();
      const rows = await Promise.all(
        Array.from({ length: n }, async (_, k) => {
          const raw = new TextEncoder().encode(
            `From: s@x.example\r\nSubject: seed ${from + k}\r\nMessage-ID: <seed-${from + k}@x.example>\r\n\r\nbody\r\n`,
          );
          const blob = await blobKey(env.BLOB_SECRET, box, raw);
          await blobs.put(blob, raw);
          const at = new Date(base + k);
          const id = uuidv7(at.getTime(), (into) => crypto.getRandomValues(into));
          return { id, blob, at: at.toISOString() };
        }),
      );
      await env.MAIL_DB.prepare(
        `INSERT INTO deliveries (id, blob, mailbox, received_at, via)
         SELECT json_extract(value,'$.id'), json_extract(value,'$.blob'), ?, json_extract(value,'$.at'), 'seed' FROM json_each(?)`,
      )
        .bind(box, JSON.stringify(rows))
        .run();
      return json({ ok: true });
    }
    if (url.pathname === "/ping") {
      await mailbox().ping();
      return json({ ok: true });
    }
    if (url.pathname === "/expunge") {
      const uids = await request.json();
      await mailbox().mark(uids);
      await mailbox().expunge(uids);
      return json({ ok: true });
    }
    if (url.pathname === "/rows") {
      const row = await env.MAIL_DB.prepare(
        "SELECT COUNT(*) AS n FROM deliveries WHERE mailbox = ?",
      )
        .bind(box)
        .first();
      return json({ n: row.n });
    }
    if (url.pathname === "/objects") {
      let n = 0;
      let cursor;
      do {
        const page = await env.MAIL_BLOBS.list({ prefix: `${box}/`, cursor, limit: 1000 });
        n += page.objects.length;
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
      return json({ n });
    }
    if (url.pathname === "/erased") return json({ n: await mailbox().erased() });
    return new Response(null, { status: 404 });
  },
};
