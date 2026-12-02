// A test fixture on local workerd: the app-password login behind the limiter, over a verify call kept in KV,
// in real IMAP and submission sessions. The verify call stands in for platform-kit's; it counts its reads in D1.
import { EmailMessage } from "cloudflare:email";
import { DurableObject, env } from "cloudflare:workers";
import { imapObjects, imapWorker, limiterObject, submitObject } from "@rafters/mail-cloudflare";
import { appPasswordLogin } from "../../src/app-password.ts";
import { limited } from "../../src/limited.ts";

const READ = { imap: ["connect"] };
const SEND = { smtp: ["send"] };

/** The refusal better-auth throws, by its code. */
class Refused extends Error {
  code = "INVALID_APP_PASSWORD";
}

const reads = () =>
  env.MAIL_DB.exec(
    "CREATE TABLE IF NOT EXISTS fixture_reads (k TEXT PRIMARY KEY, n INTEGER NOT NULL)",
  );
const verifyApi = {
  async verifyAppPassword({ body }) {
    await reads();
    await env.MAIL_DB.prepare(
      "INSERT INTO fixture_reads (k, n) VALUES ('n', 1) ON CONFLICT (k) DO UPDATE SET n = n + 1",
    ).run();
    if ((await env.FIXTURE_KEYS.get("down")) !== null) throw new Error("auth is down");
    const row = await env.FIXTURE_KEYS.get(`key:${body.email}`, "json");
    if (row === null || row.password !== body.password || row.revoked) {
      throw new Refused("Invalid app password");
    }
    return {
      user: { id: `user-${body.email}`, email: body.email },
      key: { id: row.id, permissions: row.permissions },
    };
  },
};
const mailboxOf = ({ email }) => env.FIXTURE_KEYS.get(`box:${email}`);
const imapLogin = appPasswordLogin(verifyApi, "mail.test", mailboxOf, READ);
const submitLogin = appPasswordLogin(verifyApi, "mail.test", mailboxOf, SEND);

// A clock a day ahead: no run reaches a window's end, so a count never resets mid-test (NFR-MAIL-004).
export const LoginLimiter = limiterObject(DurableObject, { now: () => Date.now() + 86_400_000 });
const limiterFor = (address) => env.LOGIN_LIMITER.get(env.LOGIN_LIMITER.idFromName(address));
const objects = imapObjects(DurableObject, limited(limiterFor, imapLogin));
export const { ImapSession, ImapMailbox } = objects;
export const SubmitSession = submitObject(
  DurableObject,
  (from, to, raw) => new EmailMessage(from, to, raw),
  limited(limiterFor, submitLogin),
);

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

const front = imapWorker();

export default {
  async fetch(request, e) {
    const url = new URL(request.url);
    const q = url.searchParams;
    if (url.pathname === "/fixture/put") {
      const email = q.get("email");
      await env.FIXTURE_KEYS.put(
        `key:${email}`,
        JSON.stringify({
          id: `key-${email}`,
          password: q.get("password"),
          permissions: q.get("send") === "1" ? { ...READ, ...SEND } : READ,
          revoked: false,
        }),
      );
      await env.FIXTURE_KEYS.put(`box:${email}`, q.get("mailbox"));
      return Response.json(true);
    }
    if (url.pathname === "/fixture/revoke") {
      const key = `key:${q.get("email")}`;
      await env.FIXTURE_KEYS.put(
        key,
        JSON.stringify({ ...(await env.FIXTURE_KEYS.get(key, "json")), revoked: true }),
      );
      return Response.json(true);
    }
    if (url.pathname === "/fixture/down") {
      if (q.get("on") === "1") await env.FIXTURE_KEYS.put("down", "1");
      else await env.FIXTURE_KEYS.delete("down");
      return Response.json(true);
    }
    if (url.pathname === "/fixture/reads") {
      await reads();
      const { results } = await env.MAIL_DB.prepare("SELECT n FROM fixture_reads").all();
      return Response.json(results[0]?.n ?? 0);
    }
    if (url.pathname === "/fixture/seed") {
      await seed(q.get("mailbox"));
      return Response.json(true);
    }
    if (url.pathname === "/fixture/guess") {
      // `count` wrong logins from one address, one after another, each by way of the limiter.
      const guarded = limited(limiterFor, imapLogin);
      const before = await (
        await this.fetch(new Request("http://fixture/fixture/reads"), e)
      ).json();
      for (let i = 0; i < Number(q.get("count")); i += 1) {
        await guarded(q.get("email"), "not-the-password", q.get("address"));
      }
      const after = await (await this.fetch(new Request("http://fixture/fixture/reads"), e)).json();
      return Response.json({ reached: after - before });
    }
    return front.fetch(request, e);
  },
};
