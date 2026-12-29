// A test fixture on local workerd: the real receiving, submission, IMAP and sending Workers over the
// real migrations, with what a test needs to set up and to read back everything that is stored.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import {
  emailWorker,
  imapObjects,
  imapWorker,
  sendingWorker,
  submitObject,
} from "../../../src/index.ts";

/** Anyone with the password logs in to the mailbox its address's local part names. */
const login = async (user, password) => (password === "pw" ? user.split("@")[0] : null);
const objects = imapObjects(DurableObject, login);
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

export const ImapSession = objects.ImapSession;
export class ImapMailbox extends objects.ImapMailbox {
  /** What this mailbox object holds. */
  async stored() {
    return tables(async (sql) => [...this.ctx.storage.sql.exec(sql)]);
  }
}
export class SubmitSession extends Submit {
  constructor(ctx, e) {
    // The binding counts each message it is handed, so the test can see what was sent.
    const EMAIL = {
      send: async (message) => {
        await e.HANDED.put(crypto.randomUUID(), message.to);
        return e.EMAIL.send(message);
      },
    };
    super(ctx, { ...e, EMAIL });
  }
}

const receiving = emailWorker();
const front = imapWorker();
const sending = sendingWorker({});

export default {
  email: (message, e) => receiving.email(message, e),
  queue: (batch, e) => sending.queue(batch, e),
  async fetch(request, e) {
    const url = new URL(request.url);
    if (url.pathname === "/fixture/sql") {
      const statements = await request.json();
      await env.MAIL_DB.batch(statements.map((sql) => env.MAIL_DB.prepare(sql)));
      return Response.json(true);
    }
    if (url.pathname === "/fixture/stored") {
      const listed = await env.MAIL_BLOBS.list({ include: ["customMetadata", "httpMetadata"] });
      const boxes = {};
      for (const name of url.searchParams.getAll("mailbox")) {
        boxes[name] = await env.IMAP_MAILBOX.get(env.IMAP_MAILBOX.idFromName(name)).stored();
      }
      return Response.json({
        objects: listed.objects.map(({ key, customMetadata, httpMetadata }) => ({
          key,
          customMetadata,
          httpMetadata,
        })),
        database: await tables(async (sql) => (await env.MAIL_DB.prepare(sql).all()).results),
        boxes,
        handed: (await env.HANDED.list()).keys.length,
      });
    }
    if (url.pathname === "/fixture/event") {
      await env.EVENTS.send(await request.json());
      return Response.json(true);
    }
    return front.fetch(request, e);
  },
};
