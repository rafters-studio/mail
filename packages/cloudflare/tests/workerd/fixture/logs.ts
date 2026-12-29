// A test fixture on local workerd for what is logged: the real receiving, submission and IMAP Workers
// and objects over the real migrations, with one failure at a time that a test can arm at any binding,
// and every console.error call kept as it was made.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import { emailWorker, imapObjects, imapWorker, submitObject } from "../../../src/index.ts";

/** The armed failure: where it is thrown, and what its message says. */
let armed = { at: "", message: "" };
/** Reads of BLOB_SECRET since the arming. */
let secretReads = 0;
/** A built-in class, so its name is the same wherever it is read. */
function fail(at) {
  if (armed.at === at) throw new RangeError(armed.message);
}

/** Each call's arguments. An Error is spelled out, since JSON would drop what it holds. */
let lines = [];
console.error = (...args) => {
  lines.push(
    args.map((a) =>
      a instanceof Error ? { name: a.name, message: a.message, stack: a.stack } : a,
    ),
  );
};

/** A namespace whose stubs throw at the method that is armed. */
const namespace = (real) => ({
  idFromName: (name) => real.idFromName(name),
  idFromString: (id) => real.idFromString(id),
  get: (id) =>
    new Proxy(
      {},
      {
        get:
          (_, method) =>
          async (...args) => {
            fail(method);
            const stub = real.get(id);
            return stub[method](...args);
          },
      },
    ),
});
/** A bucket that throws at a read, a delete, a Sent copy's put or any other put. */
const bucket = (real) => ({
  get: async (key) => {
    fail("get");
    return real.get(key);
  },
  delete: async (keys) => {
    fail("delete");
    return real.delete(keys);
  },
  put: async (key, value) => {
    fail(key.includes("/Sent/") ? "put-sent" : "put-inbox");
    return real.put(key, value);
  },
});

/** Anyone with the password logs in to the mailbox its address's local part names. */
const login = async (user, password) => (password === "pw" ? user.split("@")[0] : null);
const objects = imapObjects(DurableObject, login);
const Submit = submitObject(
  DurableObject,
  (from, to, raw) => new EmailMessage(from, to, raw),
  login,
);

export class ImapSession extends objects.ImapSession {
  constructor(ctx, e) {
    super(ctx, { ...e, IMAP_MAILBOX: namespace(e.IMAP_MAILBOX) });
  }
}
export class ImapMailbox extends objects.ImapMailbox {
  constructor(ctx, e) {
    const wrapped = {
      ...e,
      IMAP_SESSION: namespace(e.IMAP_SESSION),
      MAIL_BLOBS: bucket(e.MAIL_BLOBS),
      MAIL_DB: {
        prepare: (sql) => {
          fail("prepare");
          return e.MAIL_DB.prepare(sql);
        },
        batch: (statements) => e.MAIL_DB.batch(statements),
      },
    };
    // A pull reads the secret once before its first row, so the second read is inside that row.
    Object.defineProperty(wrapped, "BLOB_SECRET", {
      get: () => {
        if (++secretReads > 1) fail("secret");
        return e.BLOB_SECRET;
      },
    });
    super(ctx, wrapped);
  }
  async runAlarm() {
    await super.alarm();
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
    super(ctx, {
      ...e,
      EMAIL,
      IMAP_MAILBOX: namespace(e.IMAP_MAILBOX),
      MAIL_BLOBS: bucket(e.MAIL_BLOBS),
    });
  }
}

const receiving = emailWorker();
const front = imapWorker();
const mailbox = (name) => env.IMAP_MAILBOX.get(env.IMAP_MAILBOX.idFromName(name));

export default {
  email: (message, e) =>
    receiving.email(message, { ...e, IMAP_MAILBOX: namespace(e.IMAP_MAILBOX) }),
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    switch (url.pathname) {
      case "/fixture/sql": {
        const statements = await request.json();
        await env.MAIL_DB.batch(statements.map((sql) => env.MAIL_DB.prepare(sql)));
        return Response.json(true);
      }
      case "/fixture/arm":
        armed = { at: q.get("at"), message: q.get("message") };
        secretReads = 0;
        return Response.json(true);
      case "/fixture/lines":
        return Response.json(lines);
      case "/fixture/clear":
        lines = [];
        return Response.json(true);
      case "/fixture/alarm":
        await mailbox(q.get("box")).runAlarm();
        return Response.json(true);
      case "/fixture/revoke":
        return Response.json(await mailbox(q.get("box")).revoke());
      case "/fixture/delivery": {
        const row = await env.MAIL_DB.prepare("SELECT id FROM deliveries WHERE mailbox = ?")
          .bind(q.get("box"))
          .first();
        return Response.json(row.id);
      }
      default:
        return front.fetch(request, e);
    }
  },
};
