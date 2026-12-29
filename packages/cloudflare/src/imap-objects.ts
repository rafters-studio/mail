// The session and mailbox objects (Cloudflare Durable Objects hibernation docs): "When a Durable Object
// receives no events (such as alarms or messages) for a short period, it is evicted from memory." A mail
// app holds a connection for hours and says almost nothing, so everything a session told its client is
// saved before it is sent, and a woken object goes on from what was saved. Durable Objects are classes by
// Cloudflare's definition, so these are the exception to the writer's one class.
import { createImapSession, type ImapSession, type ImapStore } from "@rafters/mail/imap";
import { binary, type Read, readMessage } from "@rafters/mail/read";
import { timer, type Deadline } from "@rafters/mail/send";
import { z } from "zod";
import { type D1Like, d1Deliveries } from "./d1.ts";
import { messageIdHash } from "./keys.ts";
import { errorName, octets } from "./octets.ts";
import { type R2Like, r2Blobs } from "./r2.ts";

/** The part of an R2 object a mailbox reads. */
export type R2ObjectLike = { arrayBuffer(): Promise<ArrayBuffer> };
/** The part of R2Bucket a mailbox reads. */
export type R2Reader = { get(key: string): Promise<R2ObjectLike | null> };
/** The part of a hibernating WebSocket the session object uses. */
export type SocketLike = {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
};
/** Durable Object SQLite; a BLOB comes back as an ArrayBuffer. */
export type SqlLike = {
  exec(
    sql: string,
    ...values: (string | number | Uint8Array | null)[]
  ): Iterable<Record<string, unknown>>;
};
/** The parts of DurableObjectState the objects use. */
export type DurableObjectStateLike = {
  readonly id: { readonly name?: string; toString(): string };
  readonly storage: {
    readonly sql: SqlLike;
    transactionSync<T>(run: () => T): T;
    deleteAll(): Promise<void>;
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
  acceptWebSocket(socket: SocketLike): void;
  getWebSockets(): SocketLike[];
  waitUntil(work: Promise<unknown>): void;
};
/** A session object over RPC; results are unknown here and parsed where they are read. */
export type SessionStub = {
  fetch(request: Request): Promise<Response>;
  changed(): Promise<unknown>;
  revoked(): Promise<unknown>;
};
/** A submission object over RPC; results are unknown here and parsed where they are read. */
export type SubmitStub = {
  fetch(request: Request): Promise<Response>;
  revoked(): Promise<unknown>;
};
/** A mailbox object over RPC; results are unknown here and parsed where they are read. */
export type MailboxStub = {
  open(mailbox: string, session: string): Promise<unknown>;
  held(uids: number[]): Promise<unknown>;
  bytes(uid: number): Promise<unknown>;
  setFlags(uid: number, change: FlagChange, flags: string[]): Promise<unknown>;
  expunge(uids: number[]): Promise<unknown>;
  setRetention(until: number | null): Promise<unknown>;
  forget(session: string): Promise<unknown>;
  ping(): Promise<unknown>;
  register(session: string): Promise<unknown>;
  registerSubmission(session: string): Promise<unknown>;
  forgetSubmission(session: string): Promise<unknown>;
  revoke(): Promise<unknown>;
};
/** The parts of a Durable Object namespace the objects use. */
export type NamespaceOf<S> = {
  idFromName(name: string): unknown;
  idFromString(hex: string): unknown;
  newUniqueId(): unknown;
  get(id: unknown): S;
};
/** The objects' bindings, by the names wrangler.jsonc gives them. */
export type ImapBindings = {
  MAIL_DB: D1Like;
  MAIL_BLOBS: R2Reader & R2Like;
  IMAP_SESSION: NamespaceOf<SessionStub>;
  IMAP_MAILBOX: NamespaceOf<MailboxStub>;
  SUBMIT_SESSION?: NamespaceOf<Pick<SubmitStub, "revoked">>;
  BRIDGE_SECRET: string;
  BLOB_SECRET: string;
};

/** What the runtime calls on a session object. */
type SessionObject = {
  fetch(request: Request): Promise<Response>;
  webSocketMessage(ws: SocketLike, message: string | ArrayBuffer): Promise<void>;
  webSocketClose(ws: SocketLike): Promise<void>;
  webSocketError(ws: SocketLike): Promise<void>;
  alarm(): Promise<void>;
  changed(): Promise<boolean>;
  revoked(): Promise<number>;
};
/** What the runtime and the sessions call on a mailbox object. */
type MailboxObject = {
  open(mailbox: string, session: string): Promise<z.output<typeof openedSchema> | null>;
  held(uids: number[]): Promise<z.output<typeof heldSchema>[]>;
  bytes(uid: number): Promise<Uint8Array | null>;
  setFlags(uid: number, change: FlagChange, flags: string[]): Promise<string[]>;
  expunge(uids: number[]): Promise<number[]>;
  setRetention(until: number | null): Promise<void>;
  forget(session: string): Promise<void>;
  ping(): Promise<void>;
  register(session: string): Promise<void>;
  registerSubmission(session: string): Promise<void>;
  forgetSubmission(session: string): Promise<void>;
  revoke(): Promise<{ told: number; closed: number; failed: number }>;
  alarm(): Promise<void>;
};

/** Why a delivery gave no message, as the skipped table's CHECK has it. */
type SkipReason = "held-message-id" | "no-blob" | "unreadable";

declare const WebSocketPair: new () => { 0: SocketLike; 1: SocketLike };

const MIB = 1024 * 1024;
const GREETING_ALARM_MS = 60_000;
const MAX_FRAMES_BEFORE_LOGIN = 100;
const MAILBOX_ALARM_MS = 300_000;
const TELL_BOUND_MS = 10_000;
// RFC 3501 5.4: "If a server has an inactivity autologout timer, the duration of that timer MUST be at least 30 minutes."
const AUTOLOGOUT_MS = 1_800_000;
// A session not in IDLE hears of an expunge only at its next command, so a silent one logs out first.
// One in IDLE is told at once, and a lost tell comes again at the next alarm, bounded by the tell's bound.
const ERASE_WINDOW_MS = AUTOLOGOUT_MS + MAILBOX_ALARM_MS + TELL_BOUND_MS;
const ERASE_BATCH = 500;
// Set before an erase's work, so a kill during it resumes this soon and not at the next 300 s alarm.
const ERASE_RETRY_MS = 30_000;
const AUTOLOGOUT = new TextEncoder().encode("* BYE Autologout\r\n");
const PAGE = 100;
const CURSOR_BEHIND_MS = 600_000;
// RFC 5322 2.1.1: a stranger can fold a Message-ID of any size in legal lines, and a row holds 2 MB.
const MAX_MESSAGE_ID = 998;
const REVOKED = new TextEncoder().encode("* BYE credential revoked\r\n");

const heldSchema = z.object({
  uid: z.number(),
  flags: z.array(z.string()),
  internalDate: z.date(),
  size: z.number(),
});
const openedSchema = z.object({
  uidValidity: z.number(),
  uidNext: z.number(),
  messages: z.array(heldSchema),
});
const bytesSchema = z.instanceof(Uint8Array).nullable();
const stateRowSchema = z.object({
  k: z.string(),
  v: z.union([z.string(), z.instanceof(ArrayBuffer).transform((b) => binary(new Uint8Array(b)))]),
});
const savedSchema = z.object({ snapshot: z.string(), buffer: z.string() });
const phaseOnlySchema = z.object({ phase: z.object({ name: z.string() }) });
const messageRowSchema = z
  .object({ uid: z.number(), flags: z.string(), internal_date: z.string(), size: z.number() })
  .transform((row) => ({
    uid: row.uid,
    flags: z.array(z.string()).parse(JSON.parse(row.flags)),
    internalDate: new Date(row.internal_date),
    size: row.size,
  }));
const deliverySchema = z.object({
  id: z.string(),
  blob: z.string(),
  received_at: z.string(),
  via: z.string(),
});

const MAILBOX_TABLES = [
  `CREATE TABLE IF NOT EXISTS messages (
    uid INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery TEXT NOT NULL UNIQUE,
    blob TEXT NOT NULL,
    mid_hash TEXT,
    internal_date TEXT NOT NULL,
    size INTEGER NOT NULL,
    flags TEXT NOT NULL DEFAULT '[]',
    expunged INTEGER NOT NULL DEFAULT 0 CHECK (expunged IN (0, 1)),
    expunged_at INTEGER,
    erased INTEGER NOT NULL DEFAULT 0 CHECK (erased IN (0, 1))
  )`,
  "CREATE INDEX IF NOT EXISTS messages_mid_hash ON messages (mid_hash)",
  "CREATE INDEX IF NOT EXISTS messages_blob ON messages (blob)",
  "CREATE INDEX IF NOT EXISTS messages_due ON messages (expunged_at) WHERE expunged = 1 AND erased = 0",
  `CREATE TABLE IF NOT EXISTS skipped (
    delivery TEXT PRIMARY KEY,
    reason TEXT NOT NULL CHECK (reason IN ('held-message-id', 'no-blob', 'unreadable')),
    mid_hash TEXT,
    blob TEXT,
    skipped_at INTEGER NOT NULL
  )`,
  "CREATE TABLE IF NOT EXISTS waiting (delivery TEXT PRIMARY KEY, blob TEXT NOT NULL, received_at TEXT NOT NULL, via TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS sessions (name TEXT PRIMARY KEY)",
  "CREATE TABLE IF NOT EXISTS submit_sessions (name TEXT PRIMARY KEY)",
];
const MESSAGE_COLUMNS = "uid, flags, internal_date, size";

/**
 * Form 01a19daa, Pulling: what a repeat of this message has too. Its Message-ID and the moment of its Date,
 * since some senders put one Message-ID on different mail. For what mail wrote itself, a Sent copy or a
 * notice, the Message-ID alone, since a retry can carry a new Date. Null when nothing tells a repeat.
 */
function identity({ messageId, date }: Read, via: string): string | null {
  if (messageId === null || messageId.length > MAX_MESSAGE_ID) return null;
  if (via === "submission" || via === "notice") return messageId;
  const sent = date?.instant ?? null;
  return sent === null ? null : `${messageId}\0${sent.getTime()}`;
}

/** How `ImapStore.setFlags` changes a message's flags. */
type FlagChange = Parameters<ImapStore["setFlags"]>[3];

/** RFC 3501 6.4.6 over the flags held: compared without case, kept in order, added at the end. */
function changed(held: string[], change: FlagChange, flags: string[]): string[] {
  const has = (list: string[], flag: string): boolean =>
    list.some((f) => f.toLowerCase() === flag.toLowerCase());
  if (change === "add") return [...held, ...flags.filter((f) => !has(held, f))];
  if (change === "remove") return held.filter((f) => !has(flags, f));
  return flags;
}

/**
 * Form 01a19daa: what a session object has stored, read as binary text. The table is made on the
 * first write, so a dead name reached by a late tell finds nothing and leaves no database behind.
 */
export function readState(sql: SqlLike): Map<string, string> {
  const made = [...sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'state'")];
  if (made.length === 0) return new Map();
  return new Map(
    [...sql.exec("SELECT k, v FROM state")].map((row) => {
      const { k, v } = stateRowSchema.parse(row);
      return [k, v];
    }),
  );
}

/**
 * Form 01a19daa: one transaction writing only what differs from what is stored, so a NOOP loop before
 * login costs no rows. It gives the rows that changed.
 */
export function saveState(
  storage: DurableObjectStateLike["storage"],
  stored: Map<string, string>,
  wanted: [string, string][],
): [string, string][] {
  const changes = wanted.filter(([k, v]) => stored.get(k) !== v);
  if (changes.length === 0) return changes;
  storage.transactionSync(() => {
    storage.sql.exec("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v BLOB)");
    for (const [k, v] of changes) {
      // The buffer is a raw BLOB, so binary bytes do not expand.
      const value = k === "buffer" ? octets(v) : v;
      storage.sql.exec(
        "INSERT INTO state (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
        k,
        value,
      );
    }
  });
  for (const [k, v] of changes) stored.set(k, v);
  return changes;
}

/** Form 01a19daa: a reply goes in frames of at most 1 MiB, in order. */
export function sendFrames(ws: SocketLike, bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length; at += MIB) ws.send(bytes.subarray(at, at + MIB));
}

/** Cloudflare WebSockets docs: a frame is text or binary, and a string is handled as its UTF-8 octets. */
export function frameBytes(message: string | ArrayBuffer): Uint8Array {
  return typeof message === "string" ? new TextEncoder().encode(message) : new Uint8Array(message);
}

/**
 * Form 01a19daa, Pulling: a delivery's id is a UUIDv7 of its receipt time, so the cursor is its 48-bit
 * millisecond prefix lowered by ten minutes, dashed like the ids it is compared with, because a `-`
 * sorts below any hex digit.
 */
function cursorBehind(id: string): string {
  const millis = parseInt(id.replace("-", "").slice(0, 12), 16) - CURSOR_BEHIND_MS;
  const prefix = millis.toString(16).padStart(12, "0");
  return `${prefix.slice(0, 8)}-${prefix.slice(8)}`;
}

/** Form 01a19daa, Telling: a call that passes its bound counts as a rejection. */
function bounded(deadline: Deadline, work: () => Promise<unknown>): Promise<unknown> {
  const bound = deadline(TELL_BOUND_MS, "no answer in 10 seconds");
  return new Promise((resolve, reject) => {
    bound.signal.addEventListener("abort", () => reject(bound.signal.reason), { once: true });
    work()
      .then(resolve, reject)
      .finally(() => bound.clear());
  });
}

/**
 * Form 01a19daa, Closures: the two Durable Object classes, built on the Worker's own base class, so
 * no package imports `cloudflare:workers`, with `login` deciding who gets in: it gives the mailbox or null.
 */
export function imapObjects<C extends DurableObjectStateLike, E extends ImapBindings>(
  Base: abstract new (ctx: C, env: E) => object,
  login: (user: string, password: string, address: string) => Promise<string | null>,
  options: { deadline?: Deadline; now?: () => number } = {},
): {
  ImapSession: new (ctx: C, env: E) => SessionObject;
  ImapMailbox: new (ctx: C, env: E) => MailboxObject;
} {
  const { deadline = timer, now: time = Date.now } = options;
  class ImapSessionObject extends Base implements SessionObject {
    readonly #ctx: C;
    readonly #env: E;
    #session: ImapSession | null = null;
    #stored: Map<string, string> | null = null;
    #ended = false;
    // In memory: counting in a row would write the rows the cap exists to save.
    #frames = 0;

    constructor(ctx: C, env: E) {
      super(ctx, env);
      this.#ctx = ctx;
      this.#env = env;
    }

    /** Form 01a19daa: every store call goes to the account's mailbox, so this object holds no mail. */
    #mailbox(account: string): MailboxStub {
      const mailboxes = this.#env.IMAP_MAILBOX;
      return mailboxes.get(mailboxes.idFromName(account));
    }

    /** What is stored, read once per instance, since nothing else writes it. */
    #state(): Map<string, string> {
      this.#stored ??= readState(this.#ctx.storage.sql);
      return this.#stored;
    }

    /** Form 01a19daa: the session's store; `login` is handed the client address stored at fetch. */
    #store(): ImapStore {
      const name = this.#ctx.id.toString();
      return {
        login: (user, password) =>
          login(user, password, z.string().parse(this.#state().get("address"))),
        mailboxes: async () => ["INBOX"],
        open: async (account, mailbox) =>
          openedSchema.nullable().parse(await this.#mailbox(account).open(mailbox, name)),
        held: async (account, _mailbox, uids) =>
          z.array(heldSchema).parse(await this.#mailbox(account).held(uids)),
        bytes: async (account, _mailbox, uid) =>
          bytesSchema.parse(await this.#mailbox(account).bytes(uid)),
        setFlags: async (account, _mailbox, uid, change, flags) =>
          z.array(z.string()).parse(await this.#mailbox(account).setFlags(uid, change, flags)),
        expunge: async (account, _mailbox, uids) =>
          z.array(z.number()).parse(await this.#mailbox(account).expunge(uids)),
      };
    }

    /** Form 01a19daa: the session in memory, or a new one resumed from what is stored. */
    #live(): ImapSession {
      if (this.#session !== null) return this.#session;
      const { snapshot, buffer } = savedSchema.parse(Object.fromEntries(this.#state()));
      const saved = z.record(z.string(), z.unknown()).parse(JSON.parse(snapshot));
      this.#session = createImapSession({ store: this.#store(), resume: { ...saved, buffer } });
      return this.#session;
    }

    /** Form 01a19daa: saves what differs; becoming authenticated registers with the mailbox. */
    async #save(session: ImapSession, also: [string, string][] = []): Promise<void> {
      const { buffer, ...rest } = session.snapshot();
      const wanted: [string, string][] = [
        ["snapshot", JSON.stringify(rest)],
        ["buffer", buffer],
        ...also,
      ];
      if ("account" in rest.phase) wanted.push(["account", rest.phase.account]);
      const changes = saveState(this.#ctx.storage, this.#state(), wanted);
      if ("account" in rest.phase && changes.some(([k]) => k === "account")) {
        await this.#mailbox(rest.phase.account).register(this.#ctx.id.toString());
      }
    }

    /**
     * Form 01a19daa, Ending: the mailbox is told before the state goes, since deleting first loses the
     * account and a dead name keeps its mailbox waking. deleteAll deallocates the object; a forget that
     * rejects is logged and the state still goes, since a tell's false cleans the name.
     */
    async #end(): Promise<void> {
      this.#ended = true;
      const account = readState(this.#ctx.storage.sql).get("account");
      if (account !== undefined) {
        try {
          await this.#mailbox(account).forget(this.#ctx.id.toString());
        } catch (error) {
          console.error(`imap session: forget failed: ${errorName(error)}`);
        }
      }
      await this.#ctx.storage.deleteAll();
      this.#stored = null;
    }

    /** RFC 3501 5.4 lets a server close a connection; the socket goes first, then the state. */
    async #close(ws: SocketLike, code: number): Promise<void> {
      ws.close(code);
      await this.#end();
    }

    /** Form 01a19daa: saves, then sends, so a crash loses a reply and never leaves the client ahead. */
    async #deliver(ws: SocketLike, session: ImapSession, reply: Uint8Array): Promise<boolean> {
      if (this.#ended) return false;
      await this.#save(session);
      sendFrames(ws, reply);
      return true;
    }

    /** Form 01a19daa: a store failure or a failed save closes with 1011 and ends; the client reconnects. */
    async #guarded(ws: SocketLike, work: () => Promise<boolean>): Promise<boolean> {
      try {
        return await work();
      } catch (error) {
        if (!this.#ended) {
          console.error(`imap session: failed: ${errorName(error)}`);
          await this.#close(ws, 1011);
        }
        return false;
      }
    }

    /** Form 01a19daa: one object per connection, with the client address it will log in from. */
    async fetch(request: Request): Promise<Response> {
      const address = request.headers.get("X-Client-Address");
      if (!address) return new Response(null, { status: 400 });
      const { 0: client, 1: server } = new WebSocketPair();
      this.#ctx.acceptWebSocket(server);
      const session = createImapSession({ store: this.#store() });
      this.#session = session;
      await this.#save(session, [["address", address]]);
      await this.#ctx.storage.setAlarm(time() + GREETING_ALARM_MS);
      sendFrames(server, session.greeting());
      const upgraded: ResponseInit & { webSocket: SocketLike } = { status: 101, webSocket: client };
      return new Response(null, upgraded);
    }

    /** Form 01a19daa: received, saved, then sent; past 100 frames before login it closes with 1000. */
    async webSocketMessage(ws: SocketLike, message: string | ArrayBuffer): Promise<void> {
      await this.#guarded(ws, async () => {
        const session = this.#live();
        if (session.snapshot().phase.name === "not-authenticated") {
          this.#frames += 1;
          if (this.#frames > MAX_FRAMES_BEFORE_LOGIN) {
            await this.#close(ws, 1000);
            return false;
          }
        }
        const reply = await session.receive(frameBytes(message));
        const delivered = await this.#deliver(ws, session, reply);
        if (delivered && session.closed()) await this.#close(ws, 1000);
        else if (delivered) {
          // RFC 2177: a session in IDLE is told at once, so it has no autologout, and FR-MAIL-039-c2 holds.
          const { name } = session.snapshot().phase;
          if (name === "idling") await this.#ctx.storage.deleteAlarm();
          else if (name !== "not-authenticated")
            await this.#ctx.storage.setAlarm(time() + AUTOLOGOUT_MS);
        }
        return delivered;
      });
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

    /** RFC 3501 5.4: a connection that never logs in closes, and one silent past the autologout timer says BYE first. One in IDLE stays. */
    async alarm(): Promise<void> {
      const snapshot = this.#state().get("snapshot");
      if (snapshot === undefined) return;
      const { phase } = phaseOnlySchema.parse(JSON.parse(snapshot));
      if (phase.name === "idling") return;
      for (const ws of this.#ctx.getWebSockets()) {
        if (phase.name !== "not-authenticated") sendFrames(ws, AUTOLOGOUT);
        ws.close(1000);
      }
      await this.#end();
    }

    /** Form 01a19daa: false tells the mailbox to forget this name; true means the session told its client. */
    async changed(): Promise<boolean> {
      const [ws] = this.#ctx.getWebSockets();
      if (ws === undefined || !this.#state().has("snapshot")) {
        ws?.close(1000);
        return false;
      }
      return this.#guarded(ws, async () => {
        const session = this.#live();
        return this.#deliver(ws, session, await session.changed());
      });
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
  }

  class ImapMailboxObject extends Base implements MailboxObject {
    readonly #ctx: C;
    readonly #env: E;
    #pulling: Promise<void> | null = null;
    #pullAgain = false;
    #telling = false;
    #tellAgain = false;

    constructor(ctx: C, env: E) {
      super(ctx, env);
      this.#ctx = ctx;
      this.#env = env;
      const { sql } = ctx.storage;
      ctx.storage.transactionSync(() => {
        for (const table of MAILBOX_TABLES) sql.exec(table);
        // RFC 3501 2.3.1.1: D1's deliveries outlive this SQLite, so a rebuilt object takes a greater value.
        sql.exec(
          "INSERT OR IGNORE INTO meta (k, v) VALUES ('uid_validity', ?)",
          String(Math.floor(time() / 1000)),
        );
      });
    }

    /** One meta row's value, or null. */
    #meta(k: string): string | null {
      const [row] = this.#ctx.storage.sql.exec("SELECT v FROM meta WHERE k = ?", k);
      return row === undefined ? null : String(row["v"]);
    }

    /** Form 01a19daa: a commit that changes what a session should hear owes it a tell, in its own transaction. */
    #owe(): void {
      this.#ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('tell-owed', '1')");
    }

    /** Form 01a19daa, Pulling: the cursor only rises, so a row read behind it does not lower it. */
    #raiseCursor(id: string): void {
      this.#ctx.storage.sql.exec(
        "INSERT INTO meta (k, v) VALUES ('cursor', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v WHERE excluded.v > v",
        cursorBehind(id),
      );
    }

    /** Form 01a19daa: a delivery that gave no message, and why, so it is not read again and can be found. */
    #skip(id: string, reason: SkipReason, midHash: string | null, blob: string | null): void {
      console.error(`imap mailbox: skipped delivery ${id}: ${reason}`);
      this.#ctx.storage.transactionSync(() => {
        this.#ctx.storage.sql.exec(
          "INSERT INTO skipped (delivery, reason, mid_hash, blob, skipped_at) VALUES (?, ?, ?, ?, ?)",
          id,
          reason,
          midHash,
          blob,
          time(),
        );
        this.#ctx.storage.sql.exec("DELETE FROM waiting WHERE delivery = ?", id);
        this.#raiseCursor(id);
      });
    }

    /**
     * FR-MAIL-034-c20: storage failing says nothing about the message, so the delivery waits, and every
     * pull tries it until storage answers. The cursor may pass it: the waiting row is what finds it.
     */
    #wait(row: z.output<typeof deliverySchema>): void {
      this.#ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO waiting (delivery, blob, received_at, via) VALUES (?, ?, ?, ?)",
        row.id,
        row.blob,
        row.received_at,
        row.via,
      );
    }

    /**
     * Form 01a19daa, Pulling: one delivery becomes one message or one skipped row, or waits while
     * storage fails to give its bytes (FR-MAIL-034-c20). A message is shown to the person once,
     * expunged or not; a message at fault, from a stranger or from damage, must not stop every later
     * pull. It says whether a message was added.
     */
    async #take(row: z.output<typeof deliverySchema>): Promise<boolean> {
      const { sql } = this.#ctx.storage;
      // A key already held is a repeat whatever R2 has: an erase may just have taken the object this
      // row names, and a repeat is swept, where no-blob stays for good.
      const [known] = sql.exec("SELECT mid_hash FROM messages WHERE blob = ?", row.blob);
      if (known !== undefined) {
        const midHash = z.string().nullable().parse(known["mid_hash"]);
        this.#skip(row.id, "held-message-id", midHash, row.blob);
        return false;
      }
      let bytes: Uint8Array | null;
      try {
        const object = await this.#env.MAIL_BLOBS.get(row.blob);
        bytes = object === null ? null : new Uint8Array(await object.arrayBuffer());
      } catch (error) {
        console.error(`imap mailbox: delivery ${row.id} waits for storage: ${errorName(error)}`);
        this.#wait(row);
        return false;
      }
      try {
        if (bytes === null) {
          this.#skip(row.id, "no-blob", null, null);
          return false;
        }
        const same = identity(readMessage(bytes), row.via);
        const mailbox = z.string().parse(this.#ctx.id.name);
        const midHash =
          same === null ? null : await messageIdHash(this.#env.BLOB_SECRET, mailbox, same);
        const [held] = sql.exec("SELECT 1 FROM messages WHERE mid_hash = ?", midHash);
        if (held !== undefined) {
          this.#skip(row.id, "held-message-id", midHash, row.blob);
          return false;
        }
        this.#ctx.storage.transactionSync(() => {
          sql.exec(
            "INSERT OR IGNORE INTO messages (delivery, blob, mid_hash, internal_date, size) VALUES (?, ?, ?, ?, ?)",
            row.id,
            row.blob,
            midHash,
            row.received_at,
            bytes.length,
          );
          sql.exec("DELETE FROM waiting WHERE delivery = ?", row.id);
          this.#raiseCursor(row.id);
          this.#owe();
        });
        return true;
      } catch (error) {
        console.error(`imap mailbox: delivery ${row.id}: ${errorName(error)}`);
        this.#skip(row.id, "unreadable", null, null);
        return false;
      }
    }

    /**
     * Form 01a19daa, Pulling: id order is not commit order, so the page starts ten minutes behind the
     * newest id seen, and rows already held, skipped or waiting are passed over before R2 is read.
     * Waiting rows are tried first, so one that fails in this pull is not tried twice in it.
     */
    async #pullOnce(): Promise<void> {
      // Before the first row: inside #take a missing secret would skip every message as unreadable.
      z.string().min(1).parse(this.#env.BLOB_SECRET);
      const { sql } = this.#ctx.storage;
      const mailbox = z.string().parse(this.#ctx.id.name);
      let after = this.#meta("cursor") ?? "";
      let added = false;
      const waiting = [
        ...sql.exec("SELECT delivery AS id, blob, received_at, via FROM waiting ORDER BY id"),
      ];
      for (const raw of waiting) {
        if (await this.#take(deliverySchema.parse(raw))) added = true;
      }
      let page: Record<string, unknown>[];
      do {
        ({ results: page } = await this.#env.MAIL_DB.prepare(
          `SELECT id, blob, received_at, via FROM deliveries WHERE mailbox = ? AND id > ? ORDER BY id LIMIT ${PAGE}`,
        )
          .bind(mailbox, after)
          .all());
        for (const raw of page) {
          const row = deliverySchema.parse(raw);
          const [known] = sql.exec(
            "SELECT 1 FROM messages WHERE delivery = ? UNION ALL SELECT 1 FROM skipped WHERE delivery = ? UNION ALL SELECT 1 FROM waiting WHERE delivery = ?",
            row.id,
            row.id,
            row.id,
          );
          if (known === undefined && (await this.#take(row))) added = true;
          after = row.id;
        }
      } while (page.length === PAGE);
      if (added) this.#tellLater();
    }

    /** Form 01a19daa: one pull at a time, and one asked for during it runs once more, so a ping is not missed. */
    #pull(): Promise<void> {
      if (this.#pulling !== null) {
        this.#pullAgain = true;
        return this.#pulling;
      }
      const run = async (): Promise<void> => {
        do {
          this.#pullAgain = false;
          await this.#pullOnce();
        } while (this.#pullAgain);
      };
      this.#pulling = run().finally(() => {
        this.#pulling = null;
      });
      return this.#pulling;
    }

    /**
     * Form 01a19daa, Telling: every registered session, each bounded. False removes the name; a
     * rejection leaves it, with a logged line; a pass with no rejection clears what is owed, unless
     * another pass is coming to do that.
     */
    async #tellPass(): Promise<void> {
      const { sql } = this.#ctx.storage;
      const sessions = this.#env.IMAP_SESSION;
      const names = [...sql.exec("SELECT name FROM sessions")].map((row) => String(row["name"]));
      const told = await Promise.allSettled(
        names.map((name) =>
          bounded(deadline, async () => sessions.get(sessions.idFromString(name)).changed()),
        ),
      );
      let rejected = false;
      told.forEach((result, i) => {
        if (result.status === "rejected") {
          rejected = true;
          console.error(`imap mailbox: telling ${names[i]} failed: ${errorName(result.reason)}`);
        } else if (result.value === false) {
          sql.exec("DELETE FROM sessions WHERE name = ?", String(names[i]));
        }
      });
      if (!rejected && !this.#tellAgain) sql.exec("DELETE FROM meta WHERE k = 'tell-owed'");
    }

    /** Form 01a19daa, Telling: one pass at a time with one more after it, so a burst makes few calls. */
    async #tell(): Promise<void> {
      if (this.#telling) {
        this.#tellAgain = true;
        return;
      }
      this.#telling = true;
      try {
        do {
          this.#tellAgain = false;
          await this.#tellPass();
        } while (this.#tellAgain);
      } finally {
        this.#telling = false;
      }
    }

    /**
     * Form 01a19daa, Telling: nothing waits for a tell. A session's receive waits on open, and a tell
     * waits on that session's changed, queued behind that receive; waiting here hangs the mailbox.
     */
    #tellLater(): void {
      this.#ctx.waitUntil(this.#tell());
    }

    /** Form 01a19daa: INBOX alone; registers the session, pulls, and gives the rows not expunged. */
    async open(mailbox: string, session: string): Promise<z.output<typeof openedSchema> | null> {
      if (mailbox !== "INBOX") return null;
      const { storage } = this.#ctx;
      const { sql } = storage;
      sql.exec("INSERT OR IGNORE INTO sessions (name) VALUES (?)", session);
      // A pull can skip a repeat and then fail, and the sweep still has to be armed.
      try {
        await this.#pull();
      } finally {
        await this.#arm();
      }
      const chain = time() + MAILBOX_ALARM_MS;
      const set = await storage.getAlarm();
      if (set === null || set > chain) await storage.setAlarm(chain);
      const [sequence] = sql.exec("SELECT seq FROM sqlite_sequence WHERE name = 'messages'");
      return {
        uidValidity: Number(this.#meta("uid_validity")),
        uidNext: Number(sequence?.["seq"] ?? 0) + 1,
        messages: [
          ...sql.exec(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE expunged = 0 ORDER BY uid`),
        ].map((row) => messageRowSchema.parse(row)),
      };
    }

    /**
     * Form 01a19daa: those rows, expunged or not, in the order named. Durable Object SQLite allows 100
     * bound parameters, so the UIDs go as one JSON parameter.
     */
    async held(uids: number[]): Promise<z.output<typeof heldSchema>[]> {
      return [
        ...this.#ctx.storage.sql.exec(
          `SELECT ${MESSAGE_COLUMNS} FROM json_each(?) AS named JOIN messages ON uid = named.value ORDER BY named.key`,
          JSON.stringify(uids),
        ),
      ].map((row) => messageRowSchema.parse(row));
    }

    /** Served until erased; an erased row answers null without asking R2. */
    async bytes(uid: number): Promise<Uint8Array | null> {
      const [row] = this.#ctx.storage.sql.exec(
        "SELECT blob, erased FROM messages WHERE uid = ?",
        uid,
      );
      if (row === undefined || row["erased"] === 1) return null;
      const object = await this.#env.MAIL_BLOBS.get(String(row["blob"]));
      return object === null ? null : new Uint8Array(await object.arrayBuffer());
    }

    /**
     * Form 01a19daa: the row's flags change, from what it holds now, and every session hears of it.
     * One that changes nothing, as each read of a read message is, tells no one.
     */
    async setFlags(uid: number, change: FlagChange, flags: string[]): Promise<string[]> {
      const { sql } = this.#ctx.storage;
      const { next, wrote } = this.#ctx.storage.transactionSync(() => {
        const [row] = sql.exec("SELECT flags FROM messages WHERE uid = ?", uid);
        const held = z.array(z.string()).parse(JSON.parse(String(row?.["flags"] ?? "[]")));
        const next = changed(held, change, flags);
        const wrote = next.join(" ") !== held.join(" ");
        if (wrote) {
          sql.exec("UPDATE messages SET flags = ? WHERE uid = ?", JSON.stringify(next), uid);
          this.#owe();
        }
        return { next, wrote };
      });
      if (wrote) this.#tellLater();
      return next;
    }

    /**
     * Form 01a19daa: hides those of the rows still marked \Deleted, giving their UIDs, and the alarm
     * erases them after the window; an empty list, which a CLOSE with nothing marked sends, does nothing.
     */
    async expunge(uids: number[]): Promise<number[]> {
      if (uids.length === 0) return [];
      const removed = this.#ctx.storage.transactionSync(() => {
        const rows = [
          ...this.#ctx.storage.sql.exec(
            "UPDATE messages SET expunged = 1, expunged_at = ? WHERE expunged = 0 AND uid IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM json_each(messages.flags) WHERE value = ?) RETURNING uid",
            time(),
            JSON.stringify(uids),
            "\\Deleted",
          ),
        ];
        this.#owe();
        return rows.map((row) => Number(row["uid"]));
      });
      await this.#arm();
      this.#tellLater();
      return removed;
    }

    /** The retention rule, as one instant; null means none. Read when the alarm runs, not at expunge. */
    async setRetention(until: number | null): Promise<void> {
      // A value with no end is not a rule: stored, NaN would hold nothing while its caller believed it did.
      if (until !== null && !Number.isFinite(until)) {
        throw new RangeError(`retention ends at a finite instant or null, not ${until}`);
      }
      const { sql } = this.#ctx.storage;
      if (until === null) sql.exec("DELETE FROM meta WHERE k = 'retain-until'");
      else sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('retain-until', ?)", String(until));
      await this.#arm();
    }

    /** When the next erase is due, a rule pushing it out; null when nothing waits. */
    #eraseDue(): number | null {
      const [row] = this.#ctx.storage.sql.exec(
        `SELECT MIN(due) AS due FROM (
           SELECT expunged_at + ? AS due FROM messages WHERE expunged = 1 AND erased = 0
           UNION ALL SELECT skipped_at AS due FROM skipped WHERE blob IS NOT NULL)`,
        ERASE_WINDOW_MS,
      );
      const due = row?.["due"];
      if (typeof due !== "number") return null;
      return Math.max(due, Number(this.#meta("retain-until") ?? 0));
    }

    /** Moves the alarm in to what is due, since only a session keeps the 300 s chain going. */
    async #arm(): Promise<void> {
      const { storage } = this.#ctx;
      const due = this.#eraseDue();
      if (due === null) return;
      const set = await storage.getAlarm();
      if (set === null || due < set) await storage.setAlarm(due);
    }

    /**
     * One batch, in the order that survives a crash at any step. D1 first: an R2 delete first lets a
     * redelivery's put land, its record conflict with the old row, and the row go, leaving an object
     * nothing names. The row is marked last, so a crash repeats the batch, and both deletes are
     * idempotent. It says whether more may be waiting.
     */
    async #eraseBatch(): Promise<boolean> {
      const { sql } = this.#ctx.storage;
      const now = time();
      if (Number(this.#meta("retain-until") ?? 0) > now) return false;
      const rows = [
        ...sql.exec(
          "SELECT uid, delivery, blob FROM messages WHERE expunged = 1 AND erased = 0 AND expunged_at + ? <= ? ORDER BY expunged_at LIMIT ?",
          ERASE_WINDOW_MS,
          now,
          ERASE_BATCH,
        ),
      ];
      const skips = [
        ...sql.exec(
          "SELECT delivery, blob FROM skipped WHERE blob IS NOT NULL AND skipped_at <= ? LIMIT ?",
          now,
          ERASE_BATCH - rows.length,
        ),
      ];
      if (rows.length + skips.length === 0) return false;
      const ids = [...rows, ...skips].map((row) => String(row["delivery"]));
      const keys = [...rows, ...skips].map((row) => String(row["blob"]));
      const live = [
        ...sql.exec(
          "SELECT blob FROM messages WHERE erased = 0 AND expunged = 0 AND blob IN (SELECT value FROM json_each(?))",
          JSON.stringify(keys),
        ),
      ];
      const kept = new Set(live.map((row) => String(row["blob"])));
      // Work can fall due during the alarm's own pull, after it chose the next alarm. So before the
      // first delete the retry is at most 30 s out, or a failure here could leave none.
      const retry = now + ERASE_RETRY_MS;
      const set = await this.#ctx.storage.getAlarm();
      if (set === null || set > retry) await this.#ctx.storage.setAlarm(retry);
      await d1Deliveries(this.#env.MAIL_DB).erase(ids);
      await r2Blobs(this.#env.MAIL_BLOBS).erase(keys.filter((key) => !kept.has(key)));
      this.#ctx.storage.transactionSync(() => {
        sql.exec(
          "UPDATE messages SET erased = 1 WHERE uid IN (SELECT value FROM json_each(?))",
          JSON.stringify(rows.map((row) => Number(row["uid"]))),
        );
        sql.exec(
          "DELETE FROM skipped WHERE delivery IN (SELECT value FROM json_each(?))",
          JSON.stringify(skips.map((row) => String(row["delivery"]))),
        );
      });
      return rows.length + skips.length === ERASE_BATCH;
    }

    /** Form 01a19daa: a session that ended is not told again. */
    async forget(session: string): Promise<void> {
      this.#ctx.storage.sql.exec("DELETE FROM sessions WHERE name = ?", session);
    }

    /** Research 01a1a4c4: a session registers at login, or one that never selects survives revocation. */
    async register(session: string): Promise<void> {
      this.#ctx.storage.sql.exec("INSERT OR IGNORE INTO sessions (name) VALUES (?)", session);
    }

    /** A submission name has its own table, since telling reaches `sessions` through IMAP_SESSION. */
    async registerSubmission(session: string): Promise<void> {
      this.#ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO submit_sessions (name) VALUES (?)",
        session,
      );
    }

    /** A submission session that ended is not reached again. */
    async forgetSubmission(session: string): Promise<void> {
      this.#ctx.storage.sql.exec("DELETE FROM submit_sessions WHERE name = ?", session);
    }

    /**
     * Research 01a1a4c4 gives what this returns. Each session is bounded as telling is. A session that
     * closes forgets its own name; a name that gave 0 has no socket and goes here; one that failed stays,
     * so calling this again tells it again.
     */
    async revoke(): Promise<{ told: number; closed: number; failed: number }> {
      const { sql } = this.#ctx.storage;
      const names = (table: string) =>
        [...sql.exec(`SELECT name FROM ${table}`)].map((row) => String(row["name"]));
      const sessions = this.#env.IMAP_SESSION;
      const submissions = this.#env.SUBMIT_SESSION;
      const targets = [
        ...names("sessions").map((name) => ({
          table: "sessions",
          name,
          reach: () => sessions.get(sessions.idFromString(name)).revoked(),
        })),
        ...names("submit_sessions").map((name) => ({
          table: "submit_sessions",
          name,
          reach: async () => {
            if (submissions === undefined) throw new Error("SUBMIT_SESSION is not bound");
            return submissions.get(submissions.idFromString(name)).revoked();
          },
        })),
      ];
      const results = await Promise.allSettled(
        targets.map(({ reach }) => bounded(deadline, reach)),
      );
      let closed = 0;
      let failed = 0;
      for (const [i, target] of targets.entries()) {
        const result = results[i];
        if (result?.status !== "fulfilled") {
          failed += 1;
          console.error(
            `imap mailbox: revoking ${target.name} failed: ${errorName(result?.reason)}`,
          );
          continue;
        }
        const count = z.number().parse(result.value);
        closed += count;
        if (count === 0) sql.exec(`DELETE FROM ${target.table} WHERE name = ?`, target.name);
      }
      return { told: targets.length, closed, failed };
    }

    /** Form 01a19daa: receiving says a delivery was recorded; the mailbox pulls it. */
    async ping(): Promise<void> {
      try {
        await this.#pull();
      } finally {
        await this.#arm();
      }
    }

    /**
     * Form 01a19daa: the next alarm is set first, so a D1 outage cannot end the chain once Cloudflare's
     * retries stop; so a lost ping delays mail by minutes, not forever. With an erase due it is set
     * much sooner, so a kill during the batch resumes in 30 seconds. Then it pulls, tells what is
     * owed, and runs one erase batch.
     */
    async alarm(): Promise<void> {
      const now = time();
      const [registered] = this.#ctx.storage.sql.exec("SELECT 1 FROM sessions LIMIT 1");
      const due = this.#eraseDue();
      if (due !== null && due <= now) await this.#ctx.storage.setAlarm(now + ERASE_RETRY_MS);
      else if (registered !== undefined) await this.#ctx.storage.setAlarm(now + MAILBOX_ALARM_MS);
      try {
        await this.#pull();
      } catch (error) {
        console.error(`imap mailbox: pull failed: ${errorName(error)}`);
      }
      if (this.#meta("tell-owed") !== null) this.#tellLater();
      try {
        if (await this.#eraseBatch()) await this.#ctx.storage.setAlarm(time() + 1);
        else await this.#arm();
      } catch (error) {
        console.error(`imap mailbox: erase failed: ${errorName(error)}`);
      }
    }
  }

  return { ImapSession: ImapSessionObject, ImapMailbox: ImapMailboxObject };
}
