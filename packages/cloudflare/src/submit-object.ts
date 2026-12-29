// The object for one submission connection (Cloudflare Durable Objects hibernation docs): "When a
// Durable Object receives no events (such as alarms or messages) for a short period, it is evicted from
// memory." A message is held in memory and never saved, so a pause during an upload must not evict it.
// Its ports send through the binding and keep what was sent in the same journal as what was received.
// A Durable Object is a class by Cloudflare's definition, so this is the exception to the writer's one.
import { messageIdSchema, uuidv7 } from "@rafters/mail/message-id";
import { recipient } from "@rafters/mail/receive";
import { createSender, type Outcome } from "@rafters/mail/send";
import {
  createSubmission,
  type SubmitInput,
  type SubmitPorts,
  type SubmitSession,
} from "@rafters/mail/submit";
import { z } from "zod";
import { bindingTransport, type EmailBinding, type MakeMessage } from "./binding.ts";
import { type D1Like, d1Deliveries, d1Directory } from "./d1.ts";
import {
  type DurableObjectStateLike,
  frameBytes,
  type ImapBindings,
  type MailboxStub,
  type NamespaceOf,
  type R2Reader,
  readState,
  saveState,
  sendFrames,
  type SocketLike,
  type SubmitStub,
} from "./imap-objects.ts";
import { blobKey, holdHash } from "./keys.ts";
import { errorName } from "./octets.ts";
import { type R2Like, r2Blobs } from "./r2.ts";
import { d1Sends, outcomeFrom } from "./send-log.ts";

/** The object's bindings, by the names wrangler.jsonc gives them. */
export type SubmitBindings = Omit<ImapBindings, "MAIL_BLOBS" | "SUBMIT_SESSION"> & {
  MAIL_BLOBS: R2Like & R2Reader;
  EMAIL: EmailBinding;
  SUBMIT_SESSION: NamespaceOf<SubmitStub>;
  SUBMIT_HOSTNAME: string; // the name the session greets with
};
/** What delivering a notice needs, which a Worker hearing of a later bounce has too. */
type NoticeBindings = {
  MAIL_DB: D1Like;
  MAIL_BLOBS: R2Like;
  BLOB_SECRET: string;
  IMAP_MAILBOX: NamespaceOf<Pick<MailboxStub, "ping">>;
};
/** What the runtime calls on a submission object. */
type SubmitObject = {
  fetch(request: Request): Promise<Response>;
  webSocketMessage(ws: SocketLike, message: string | ArrayBuffer): Promise<void>;
  webSocketClose(ws: SocketLike): Promise<void>;
  webSocketError(ws: SocketLike): Promise<void>;
  alarm(): Promise<void>;
  revoked(): Promise<number>;
};

declare const WebSocketPair: new () => { 0: SocketLike; 1: SocketLike };

const GREETING_ALARM_MS = 60_000;
const IDLE_ALARM_MS = 300_000;
const MAX_FRAMES_BEFORE_LOGIN = 100;
// On local workerd a stall of 12 seconds evicted the object, so a timer well inside that.
const HOLD_MS = 5_000;
// Past this a run of 50 recipients has finished or died, so a row is no attempt still running.
const RUNNING_MS = 900_000;
const IDLE = new TextEncoder().encode("421 Idle\r\n");
const REVOKED = new TextEncoder().encode("421 Credential revoked\r\n");
const hostnameSchema = z.string().min(1);

/** RFC 9562 5.7: a delivery's id, whose millisecond prefix the mailbox's pull cursor reads. */
function deliveryId(at: Date): string {
  return uuidv7(at.getTime(), (into) => crypto.getRandomValues(into));
}

/** Form 01a19daa, Receiving: a delivery was recorded, and the mailbox pulls it. */
async function ping(mailboxes: NoticeBindings["IMAP_MAILBOX"], mailbox: string): Promise<void> {
  await mailboxes.get(mailboxes.idFromName(mailbox)).ping();
}

/**
 * RFC 5321 6.1: a notice is a delivery to the sender's own INBOX with no send, so it cannot loop or
 * reach another person. A retry's notice is another row and one UID, by the mailbox's `held-message-id`
 * rule. Anything thrown is the caller's: a session logs it, and a Worker has its event retried.
 */
export async function deliverNotice(
  env: NoticeBindings,
  mailbox: string,
  bytes: Uint8Array,
  to: string,
  options: { now?: () => number } = {},
): Promise<void> {
  const { now: time = Date.now } = options;
  const at = new Date(time());
  const blob = await blobKey(env.BLOB_SECRET, mailbox, bytes);
  await r2Blobs(env.MAIL_BLOBS).put(blob, bytes);
  await d1Deliveries(env.MAIL_DB).record({
    id: deliveryId(at),
    blob,
    mailbox,
    mailFrom: null,
    rcptTo: to,
    receivedAt: at,
    via: "notice",
  });
  await ping(env.IMAP_MAILBOX, mailbox);
}

/**
 * Form 01a19de8, Keeping it: the bytes sent, a delivery row and a ping, each after the mail has gone. A
 * failure is logged and changes nothing: answering 451 now would have the app retry forever. A retry
 * that claimed nothing still writes, so a crash after the send cannot leave the person with no copy;
 * `UNIQUE (blob, mailbox)` and the mailbox's `held-message-id` rule make it one Sent UID. The mailbox row
 * comes first, since a mailbox made after the migration has no Sent yet.
 */
async function keep(
  env: SubmitBindings,
  input: SubmitInput,
  blob: string,
  at: Date,
): Promise<void> {
  const sent = `${input.mailbox}/Sent`;
  try {
    await r2Blobs(env.MAIL_BLOBS).put(blob, input.bytes);
    await env.MAIL_DB.prepare("INSERT OR IGNORE INTO mailboxes (id) VALUES (?)").bind(sent).run();
    await d1Deliveries(env.MAIL_DB).record({
      id: deliveryId(at),
      blob,
      mailbox: sent,
      mailFrom: input.from,
      rcptTo: input.to.join(", "),
      receivedAt: at,
      via: "submission",
    });
    await ping(env.IMAP_MAILBOX, sent);
  } catch (error) {
    console.error(`submit: not kept: ${errorName(error)}`);
  }
}

/**
 * Form 01a19de8, A held recipient answers from its row: with one query, at this clock. A row unknown and
 * younger than the running window may belong to an attempt still running, so the app is told to try
 * again later and nobody is told it failed.
 */
async function heldOutcomes(
  db: D1Like,
  holdKey: string,
  held: string[],
  at: Date,
): Promise<Outcome[]> {
  if (held.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT recipient, state, final, stage, code, text, provider_id, updated_at FROM sends
WHERE message_id = ? AND recipient IN (SELECT value FROM json_each(?))`,
    )
    .bind(holdKey, JSON.stringify(held))
    .all();
  return results.map((row) =>
    row["state"] === "unknown" && at.getTime() - Date.parse(String(row["updated_at"])) < RUNNING_MS
      ? outcomeFrom({
          recipient: row["recipient"],
          state: "refused",
          final: 0,
          stage: "provider",
          code: null,
          text: "still sending",
        })
      : outcomeFrom(row),
  );
}

/**
 * Form 01a19de8: the session's ports on Cloudflare. `login` is the object's. `mayUse` reads the row
 * `findMailbox` would use, so a postmaster or catch-all fallback grants nothing. `submit` writes its
 * link, sends, answers each recipient in envelope order, and keeps.
 */
export function submitPorts(
  env: SubmitBindings,
  make: MakeMessage,
  login: SubmitPorts["login"],
  options: { now?: () => number } = {},
): SubmitPorts {
  const { now: time = Date.now } = options;
  const db = env.MAIL_DB;
  return {
    login,
    mayUse: async (mailbox, used) => {
      const { local, tag, domain } = recipient(used);
      if (domain === null) return false;
      const directory = d1Directory(db);
      const tagged = tag === null ? null : await directory.address(`${local}+${tag}`, domain);
      const row = tagged ?? (await directory.address(local, domain));
      return row?.enabled === true && row.mailbox === mailbox;
    },
    submit: async (input) => {
      const blob = await blobKey(env.BLOB_SECRET, `${input.mailbox}/Sent`, input.bytes);
      await db
        .prepare(
          "INSERT OR IGNORE INTO submissions (hold_key, mailbox, message_id, subject, blob, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(
          input.holdKey,
          input.mailbox,
          input.messageId,
          input.subject,
          blob,
          new Date(time()).toISOString(),
        )
        .run();
      const send = createSender({
        transport: bindingTransport(env.EMAIL, make),
        sends: d1Sends(db),
        now: () => new Date(time()),
      });
      const sent = await send({
        bytes: input.bytes,
        messageId: messageIdSchema.parse(input.holdKey),
        envelope: { from: input.from, to: input.to },
      });
      const at = new Date(time());
      const merged = [...sent.outcomes, ...(await heldOutcomes(db, input.holdKey, sent.held, at))];
      const outcomes = merged.sort(
        (a, b) => input.to.indexOf(a.recipient) - input.to.indexOf(b.recipient),
      );
      if (outcomes.some((o) => o.kind === "accepted" || o.kind === "unknown")) {
        await keep(env, input, blob, at);
      }
      return outcomes;
    },
    holdHash: (mailbox, input) => holdHash(env.BLOB_SECRET, mailbox, input),
    notify: (mailbox, bytes, to) => deliverNotice(env, mailbox, bytes, to, { now: time }),
  };
}

/**
 * Form 01a19de8, Closures: the Durable Object class, built on the Worker's own base class, so no package
 * imports `cloudflare:workers`, with `make` written where `cloudflare:email` can be imported and `login`
 * deciding who gets in: it gives the mailbox or null. It follows the IMAP session object's rules, by
 * reference, and differs where a message's lines are not commands.
 */
export function submitObject<C extends DurableObjectStateLike, E extends SubmitBindings>(
  Base: abstract new (ctx: C, env: E) => object,
  make: MakeMessage,
  login: (user: string, password: string, address: string) => Promise<string | null>,
  options: { now?: () => number } = {},
): new (ctx: C, env: E) => SubmitObject {
  const { now: time = Date.now } = options;
  return class SubmitSessionObject extends Base implements SubmitObject {
    readonly #ctx: C;
    readonly #env: E;
    #session: SubmitSession | null = null;
    #stored: Map<string, string> | null = null;
    #ended = false;
    // In memory: counting in a row would write the rows the cap exists to save.
    #frames = 0;
    #hold: ReturnType<typeof setInterval> | null = null;

    constructor(ctx: C, env: E) {
      super(ctx, env);
      this.#ctx = ctx;
      this.#env = env;
    }

    /** Research 01a1a4c4: the account's mailbox, which a logged-in session registers with. */
    #mailbox(account: string): MailboxStub {
      const mailboxes = this.#env.IMAP_MAILBOX;
      return mailboxes.get(mailboxes.idFromName(account));
    }

    /** What is stored, read once per instance, since nothing else writes it. */
    #state(): Map<string, string> {
      this.#stored ??= readState(this.#ctx.storage.sql);
      return this.#stored;
    }

    /** Form 01a19de8: a session greeting with the name in env, so it needs no state row. */
    #create(resume?: unknown): SubmitSession {
      const ports = submitPorts(
        this.#env,
        make,
        (user, password) => login(user, password, z.string().parse(this.#state().get("address"))),
        { now: time },
      );
      return createSubmission({ ports, hostname: this.#env.SUBMIT_HOSTNAME, resume });
    }

    /** Form 01a19daa: the session in memory, or a new one resumed from what is stored. */
    #live(): SubmitSession {
      this.#session ??= this.#create(JSON.parse(z.string().parse(this.#state().get("snapshot"))));
      return this.#session;
    }

    /**
     * Form 01a19daa: saves what differs. No message is here: a snapshot holds an envelope at most.
     * Logging in registers the session with its mailbox (research 01a1a4c4).
     */
    async #save(session: SubmitSession, also: [string, string][] = []): Promise<void> {
      const snapshot = session.snapshot();
      const wanted: [string, string][] = [["snapshot", JSON.stringify(snapshot)], ...also];
      if ("mailbox" in snapshot.phase) wanted.push(["account", snapshot.phase.mailbox]);
      const changes = saveState(this.#ctx.storage, this.#state(), wanted);
      if ("mailbox" in snapshot.phase && changes.some(([k]) => k === "account")) {
        await this.#mailbox(snapshot.phase.mailbox).registerSubmission(this.#ctx.id.toString());
      }
    }

    /**
     * Form 01a19de8, The message is never saved: Cloudflare's docs say a timer prevents hibernation, so
     * one is held only while a message is on its way in, and an upload that pauses is not evicted.
     */
    #holdWhileInData(session: SubmitSession): void {
      const inData = session.snapshot().phase.name === "data";
      if (inData && this.#hold === null) this.#hold = setInterval(() => undefined, HOLD_MS);
      if (!inData) this.#release();
    }

    /** The timer goes as soon as it is not needed, since the object is billed while it runs. */
    #release(): void {
      if (this.#hold !== null) clearInterval(this.#hold);
      this.#hold = null;
    }

    /**
     * Form 01a19daa, Ending: the mailbox forgets this name first; deleteAll deallocates the object; a call
     * finishing later saves and sends nothing. The read is inside the try, since a store that refuses
     * every statement must still reach deleteAll.
     */
    async #end(): Promise<void> {
      this.#ended = true;
      this.#release();
      try {
        const account = this.#state().get("account");
        if (account !== undefined) {
          await this.#mailbox(account).forgetSubmission(this.#ctx.id.toString());
        }
      } catch (error) {
        console.error(`submit session: forget failed: ${errorName(error)}`);
      }
      await this.#ctx.storage.deleteAll();
      this.#stored = null;
    }

    /** RFC 5321 4.3.2 lets a server close a connection; the socket goes first, then the state. */
    async #close(ws: SocketLike, code: number): Promise<void> {
      ws.close(code);
      await this.#end();
    }

    /** Form 01a19daa: one object per connection, with the client address it will log in from. */
    async fetch(request: Request): Promise<Response> {
      const address = request.headers.get("X-Client-Address");
      if (!address) return new Response(null, { status: 400 });
      hostnameSchema.parse(this.#env.SUBMIT_HOSTNAME);
      const { 0: client, 1: server } = new WebSocketPair();
      this.#ctx.acceptWebSocket(server);
      const session = this.#create();
      this.#session = session;
      await this.#save(session, [["address", address]]);
      await this.#ctx.storage.setAlarm(time() + GREETING_ALARM_MS);
      sendFrames(server, session.greeting());
      const upgraded: ResponseInit & { webSocket: SocketLike } = { status: 101, webSocket: client };
      return new Response(null, upgraded);
    }

    /**
     * Form 01a19de8: received, saved, then sent, so 354 goes out only after `data` is saved. After login
     * every frame moves the idle alarm, since lines inside DATA are not commands and a slow upload must
     * not die; a failure closes with 1011 and ends, and the client reconnects.
     */
    async webSocketMessage(ws: SocketLike, message: string | ArrayBuffer): Promise<void> {
      try {
        const session = this.#live();
        if (!this.#state().has("account")) {
          this.#frames += 1;
          if (this.#frames > MAX_FRAMES_BEFORE_LOGIN) {
            await this.#close(ws, 1000);
            return;
          }
        }
        const reply = await session.receive(frameBytes(message));
        if (this.#ended) return;
        await this.#save(session);
        if (this.#state().has("account")) {
          await this.#ctx.storage.setAlarm(time() + IDLE_ALARM_MS);
        }
        this.#holdWhileInData(session);
        sendFrames(ws, reply);
        if (session.closed()) await this.#close(ws, 1000);
      } catch (error) {
        console.error(`submit session: failed: ${errorName(error)}`);
        await this.#close(ws, 1011);
      }
    }

    /** Form 01a19daa: the client went; the object ends, and the socket closes. */
    async webSocketClose(ws: SocketLike): Promise<void> {
      await this.#end();
      ws.close();
    }

    /** Form 01a19daa: a socket error ends the object as a close does. */
    async webSocketError(ws: SocketLike): Promise<void> {
      await this.webSocketClose(ws);
    }

    /**
     * Form 01a19de8: a login never made closes, and passing the idle alarm answers 421 and closes, or an
     * idle session holds a bridge slot through the bridge's pings. With nothing stored the client went first.
     */
    async alarm(): Promise<void> {
      const stored = this.#state();
      if (!stored.has("snapshot")) return;
      for (const ws of this.#ctx.getWebSockets()) {
        if (stored.has("account")) ws.send(IDLE);
        ws.close(1000);
      }
      await this.#end();
    }

    /** Research 01a1a4c4: tells the client, then ends through the close path, which also forgets this name. */
    async revoked(): Promise<number> {
      const sockets = this.#ctx.getWebSockets();
      for (const ws of sockets) {
        ws.send(REVOKED);
        await this.webSocketClose(ws);
      }
      return sockets.length;
    }
  };
}
