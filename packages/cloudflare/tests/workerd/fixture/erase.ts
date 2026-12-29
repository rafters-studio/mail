// A test fixture on local workerd for erasing: the real receiving, submission and IMAP Workers and
// objects over the real migrations, with a clock of its own for each kind of object, a way to run a
// mailbox's alarm, and one crash a test can arm.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import { uuidv7 } from "@rafters/mail/message-id";
import {
  blobKey,
  emailWorker,
  imapObjects,
  imapWorker,
  r2Blobs,
  submitObject,
} from "../../../src/index.ts";

/** How far each clock is from real time; the objects take it through their `now` port. */
const skew = { mailbox: 0, session: 0 };
const clock = (kind) => ({ now: () => Date.now() + skew[kind] });
/** Anyone with the password logs in to the mailbox its address's local part names. */
const login = async (user, password) => (password === "pw" ? user.split("@")[0] : null);
const sessions = imapObjects(DurableObject, login, clock("session"));
const mailboxes = imapObjects(DurableObject, login, clock("mailbox"));
const Submit = submitObject(
  DurableObject,
  (from, to, raw) => new EmailMessage(from, to, raw),
  login,
);

/** Every row of every table of one SQLite, by table; `run` runs a statement and gives its rows. */
async function tables(run) {
  const found = await run(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' AND name NOT LIKE '!_cf!_%' ESCAPE '!'",
  );
  const all = {};
  for (const { name } of found) all[name] = await run(`SELECT * FROM ${name}`);
  return all;
}

/** Every key in the bucket. */
async function keys(bucket) {
  const all = [];
  let cursor;
  do {
    const page = await bucket.list({ cursor, limit: 1000 });
    all.push(...page.objects.map(({ key }) => key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return all;
}

export const ImapSession = sessions.ImapSession;
export class ImapMailbox extends mailboxes.ImapMailbox {
  constructor(ctx, e) {
    // An armed crash stops the object at its next delete from R2, after D1's rows have gone.
    const MAIL_BLOBS = {
      get: (key) => e.MAIL_BLOBS.get(key),
      put: (key, value) => e.MAIL_BLOBS.put(key, value),
      delete: async (dropped) => {
        if ((await e.MARKS.get("crash")) === "armed") {
          await e.MARKS.put("crash", "done");
          ctx.abort("fixture: crash");
        }
        await e.MAIL_BLOBS.delete(dropped);
      },
    };
    super(ctx, { ...e, MAIL_BLOBS });
  }
  async stored() {
    return tables(async (sql) => [...this.ctx.storage.sql.exec(sql)]);
  }
  /** Marks these deleted, as a mail app does before it expunges. */
  async mark(uids) {
    this.ctx.storage.sql.exec(
      "UPDATE messages SET flags = ? WHERE uid IN (SELECT value FROM json_each(?))",
      JSON.stringify(["\\Deleted"]),
      JSON.stringify(uids),
    );
  }
  async runAlarm() {
    await super.alarm();
  }
  /** Puts every expunge `ms` in the past and leaves no alarm, as if the window had long passed. */
  async backdate(ms) {
    this.ctx.storage.sql.exec("UPDATE messages SET expunged_at = expunged_at - ?", ms);
    await this.ctx.storage.deleteAlarm();
    return this.ctx.storage.getAlarm();
  }
}
export class SubmitSession extends Submit {
  constructor(ctx, e) {
    // One recipient the provider refuses for good.
    const EMAIL = {
      send: async (message) => {
        if (message.to.startsWith("refused@")) {
          throw Object.assign(new Error("suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
        }
        return e.EMAIL.send(message);
      },
    };
    // Every key written is marked, so a test can see that each try's bytes differed.
    const MAIL_BLOBS = {
      get: (key) => e.MAIL_BLOBS.get(key),
      delete: (dropped) => e.MAIL_BLOBS.delete(dropped),
      put: async (key, value) => {
        await e.MARKS.put(`put:${key}`, "1");
        await e.MAIL_BLOBS.put(key, value);
      },
    };
    super(ctx, { ...e, EMAIL, MAIL_BLOBS });
  }
}

/** `n` deliveries recorded for one mailbox, as receiving records them. */
async function seed(box, n) {
  const blobs = r2Blobs(env.MAIL_BLOBS);
  const base = Date.now();
  for (let from = 0; from < n; from += 500) {
    const rows = await Promise.all(
      Array.from({ length: Math.min(500, n - from) }, async (_, k) => {
        const raw = new TextEncoder().encode(
          `From: s@x.example\r\nMessage-ID: <seed-${from + k}@x.example>\r\n\r\nbody\r\n`,
        );
        const blob = await blobKey(env.BLOB_SECRET, box, raw);
        await blobs.put(blob, raw);
        const at = new Date(base + from + k);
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
  }
}

const receiving = emailWorker();
const front = imapWorker();
const mailbox = (name) => env.IMAP_MAILBOX.get(env.IMAP_MAILBOX.idFromName(name));

export default {
  email: (message, e) => receiving.email(message, e),
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    const box = q.get("box");
    switch (url.pathname) {
      case "/fixture/sql": {
        const statements = await request.json();
        await env.MAIL_DB.batch(statements.map((sql) => env.MAIL_DB.prepare(sql)));
        return Response.json(true);
      }
      case "/fixture/skew":
        skew[q.get("clock")] = Number(q.get("ms"));
        return Response.json(true);
      case "/fixture/seed":
        await seed(box, Number(q.get("n")));
        await mailbox(box).ping();
        return Response.json(true);
      case "/fixture/expunge": {
        const uids = await request.json();
        await mailbox(box).mark(uids);
        await mailbox(box).expunge(uids);
        return Response.json(true);
      }
      case "/fixture/retain":
        await mailbox(box).setRetention(Number(q.get("until")));
        return Response.json(true);
      case "/fixture/alarm":
        await mailbox(box).runAlarm();
        return Response.json(true);
      case "/fixture/backdate":
        return Response.json(await mailbox(box).backdate(Number(q.get("ms"))));
      case "/fixture/crash": {
        await env.MARKS.put("crash", "armed");
        try {
          await mailbox(box).runAlarm();
          return Response.json(false);
        } catch {
          return Response.json((await env.MARKS.get("crash")) === "done");
        }
      }
      // What is stored outside the mailbox object, so that reading it is no call to the mailbox.
      case "/fixture/outside": {
        const { results } = await env.MAIL_DB.prepare(
          "SELECT mailbox, blob FROM deliveries ORDER BY id",
        ).all();
        return Response.json({ objects: await keys(env.MAIL_BLOBS), deliveries: results });
      }
      case "/fixture/puts": {
        const { keys: marks } = await env.MARKS.list({ prefix: "put:" });
        return Response.json(marks.map(({ name }) => name));
      }
      case "/fixture/stored":
        return Response.json(await mailbox(box).stored());
      default:
        return front.fetch(request, e);
    }
  },
};
