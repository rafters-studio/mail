// Submission's fixture on local workerd: the real session, mailbox and submission objects behind the
// real Worker, with a provider that answers by the recipient's name, a clock the test moves through the
// objects' `now` port, and a way to stop an object before it keeps what it sent.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import { imapObjects, imapWorker, sendingWorker, submitObject } from "../../../../src/index.ts";

/** What the test set under a key, or null. Kept in KV, since module scope does not outlive an isolate. */
const kept = (key) => env.FIXTURE.get(key, "json");

const login = async (user, password) => {
  const row = await kept(`login:${user}`);
  return row !== null && row.password === password ? row.mailbox : null;
};

// The milliseconds the test has moved the clock on by. `now` is not async, so each event reads it first.
let moved = 0;
const now = () => Date.now() + moved;
const readClock = async () => {
  moved = Number((await kept("clock")) ?? 0);
};

/**
 * The provider: the local binding takes each message, and its answer is the recipient's name, since a
 * local binding refuses nobody and gives no id. `refused@` is refused for good, `lost@` gives no answer.
 */
const provider = (binding) => ({
  send: async (message) => {
    const { to } = message;
    await env.MAIL_DB.prepare("INSERT INTO fixture_handed (rcpt) VALUES (?)").bind(to).run();
    if (to.startsWith("refused@")) {
      throw Object.assign(new Error("suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
    }
    if (to.startsWith("lost@")) throw new Error("connection lost");
    await binding.send(message);
    return { messageId: `cf-${to}` };
  },
});

/** The blobs, which stop the object at its next put when the test has asked for it, once. */
const stoppable = (blobs, ctx) => ({
  get: (key) => blobs.get(key),
  put: async (key, value) => {
    if ((await kept("stop")) !== null) {
      await env.FIXTURE.delete("stop");
      ctx.abort("stopped before keeping");
    }
    return blobs.put(key, value);
  },
});

const objects = imapObjects(DurableObject, login, { now });
const Submit = submitObject(
  DurableObject,
  (from, to, raw) => new EmailMessage(from, to, raw),
  login,
  { now },
);

export const ImapSession = objects.ImapSession;
export class ImapMailbox extends objects.ImapMailbox {
  #sql;
  constructor(ctx, e) {
    super(ctx, e);
    this.#sql = ctx.storage.sql;
  }
  /** For the test alone: the submission sessions registered here. */
  submissions() {
    return [...this.#sql.exec("SELECT name FROM submit_sessions")].map((row) => String(row.name));
  }
}
export class SubmitSession extends Submit {
  #storage;
  // The frame being handled, so an alarm the test fires runs after it, as the runtime's would.
  #frame = Promise.resolve();
  constructor(ctx, e) {
    super(ctx, { ...e, EMAIL: provider(e.EMAIL), MAIL_BLOBS: stoppable(e.MAIL_BLOBS, ctx) });
    this.#storage = ctx.storage;
  }
  webSocketMessage(ws, message) {
    this.#frame = readClock().then(() => super.webSocketMessage(ws, message));
    return this.#frame;
  }
  /** For the test alone: runs the alarm only if its time has come on the clock, as the runtime does. */
  async fire() {
    await this.#frame;
    await readClock();
    const at = await this.#storage.getAlarm();
    if (at === null || at > now()) return false;
    await this.alarm();
    return true;
  }
}

const front = imapWorker();
const sending = sendingWorker({}, { now });

export default {
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    if (url.pathname === "/fixture/sql") {
      const results = [];
      for (const { sql, values = [] } of await request.json()) {
        results.push(
          (
            await env.MAIL_DB.prepare(sql)
              .bind(...values)
              .all()
          ).results,
        );
      }
      return Response.json(results);
    }
    if (url.pathname === "/fixture/keep") {
      await env.FIXTURE.put(q.get("key"), q.get("value"));
      return Response.json(true);
    }
    if (url.pathname === "/fixture/fire") {
      const mailboxes = env.IMAP_MAILBOX;
      const names = await mailboxes.get(mailboxes.idFromName(q.get("mailbox"))).submissions();
      const sessions = env.SUBMIT_SESSION;
      const fired = [];
      for (const name of names) fired.push(await sessions.get(sessions.idFromString(name)).fire());
      return Response.json(fired);
    }
    if (url.pathname === "/fixture/event") {
      await readClock();
      const said = [];
      const message = {
        body: await request.json(),
        ack: () => said.push("ack"),
        retry: () => said.push("retry"),
      };
      await sending.queue({ messages: [message] }, env);
      return Response.json(said);
    }
    return front.fetch(request, e);
  },
};
