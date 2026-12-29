// The mailbox and session objects' own rules, on node:sqlite behind their structural types
// (imap-world.ts), which refuses more than 100 parameters and 2 MB values as Durable Object SQLite does.
// What a mail app sees of these objects is in imap.feature.
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { frameBytes, readState, saveState } from "../src/imap-objects.ts";
import { messageIdHash } from "../src/keys.ts";
import { clock } from "./clock.ts";
import { expire, pending } from "./deadline.ts";
import {
  box,
  fakeState,
  gate,
  held,
  idAt,
  ImapMailbox,
  ImapSession,
  login,
  mail,
  MAILBOX,
  type Mailbox,
  UpgradeResponse,
  world,
} from "./imap-world.ts";

const T = 0x019cafbf0000 + 600_000 + 1000;
const LOGIN = 'a LOGIN sean@rafters.studio "correct horse"\r\n';

beforeEach(() => {
  vi.stubGlobal("Response", UpgradeResponse);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  clock.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The lines logged as errors so far. */
const logged = () => vi.mocked(console.error).mock.calls.map(([line]) => String(line));

describe("the mailbox object", () => {
  test("UIDs rise and an expunged UID is never given again", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("one@x"));
    b.deliver(idAt(T + 1, 2), mail("two@x"));
    await b.object.ping();
    expect(await b.uids()).toEqual([1, 2]);
    await b.object.setFlags(2, "replace", ["\\Deleted"]);
    await b.object.expunge([2]);
    b.deliver(idAt(T + 2, 3), mail("three@x"));
    await b.object.ping();
    const opened = await b.object.open("INBOX", "reader");
    expect(opened?.messages.map((m) => m.uid)).toEqual([1, 3]);
    expect(opened?.uidNext).toBe(4);
  });

  test("the cursor stays ten minutes behind the newest id, dashed, and never falls", async () => {
    const b = box();
    b.deliver(idAt(T), mail("base@x"));
    await b.object.ping();
    const cursor = () => String(b.rows("SELECT v FROM meta WHERE k = 'cursor'")[0]?.["v"]);
    const before = cursor();
    expect(before).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}$/);
    // Five seconds after the cursor, sharing its first eight hex digits: a `-` sorts below any digit.
    const ahead = idAt(T - 600_000 + 5000, 9);
    expect(ahead.slice(0, 8)).toBe(before.slice(0, 8));
    b.deliver(ahead, mail("ahead@x"));
    await b.object.ping();
    expect(await b.uids()).toEqual([1, 2]);
    expect(cursor()).toBe(before);
  });

  test("a Message-ID already held, expunged or not, adds no message and leaves a skipped row", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("held@x"));
    b.deliver(idAt(T + 1, 2), mail("gone@x"));
    await b.object.ping();
    await b.object.setFlags(2, "replace", ["\\Deleted"]);
    await b.object.expunge([2]);
    b.deliver(idAt(T + 2, 3), mail("held@x"));
    b.deliver(idAt(T + 3, 4), mail("gone@x"));
    await b.object.ping();
    expect(b.rows("SELECT uid FROM messages")).toHaveLength(2);
    const hashOf = (id: string) => messageIdHash("secret", MAILBOX, id);
    expect(b.rows("SELECT delivery, reason, mid_hash FROM skipped ORDER BY delivery")).toEqual([
      { delivery: idAt(T + 2, 3), reason: "held-message-id", mid_hash: await hashOf("held@x") },
      { delivery: idAt(T + 3, 4), reason: "held-message-id", mid_hash: await hashOf("gone@x") },
    ]);
  });

  test("a message with no Message-ID, or one over 998 octets, is always added", async () => {
    const b = box();
    const long = `${"a".repeat(1000)}@x`;
    b.deliver(idAt(T, 1), mail());
    b.deliver(idAt(T + 1, 2), mail());
    b.deliver(idAt(T + 2, 3), mail(long));
    b.deliver(idAt(T + 3, 4), mail(long));
    await b.object.ping();
    expect(await b.uids()).toEqual([1, 2, 3, 4]);
    expect(b.rows("SELECT mid_hash FROM messages WHERE mid_hash IS NOT NULL")).toEqual([]);
    expect(b.rows("SELECT * FROM skipped")).toEqual([]);
  });

  test("a row whose insert throws is skipped as unreadable, and stops nothing", async () => {
    const b = box();
    b.state.mem.hook.refuse = (sql, values) =>
      sql.includes("INTO messages") && values.includes(idAt(T, 1));
    b.deliver(idAt(T, 1), mail("bad@x"));
    b.deliver(idAt(T + 1, 2), mail("after@x"));
    await b.object.ping();
    expect(b.rows("SELECT delivery, reason FROM skipped")).toEqual([
      { delivery: idAt(T, 1), reason: "unreadable" },
    ]);
    expect(b.rows("SELECT delivery FROM messages")).toEqual([{ delivery: idAt(T + 1, 2) }]);
  });

  test("a waiting delivery that storage answers for resolves once, to a message or one record saying why", async () => {
    const b = box();
    const [repeat, gone, bad] = [idAt(T + 1, 2), idAt(T + 2, 3), idAt(T + 3, 4)];
    const good = idAt(T + 4, 5);
    const failing = { storage: true };
    const reads: string[] = [];
    const get = b.env.MAIL_BLOBS.get;
    b.env.MAIL_BLOBS.get = async (key) => {
      reads.push(key);
      if (failing.storage && key !== `blob/${idAt(T, 1)}`) throw new Error("R2 is out");
      return get(key);
    };
    b.state.mem.hook.refuse = (sql, values) =>
      sql.includes("INTO messages") && values.includes(bad);
    b.deliver(idAt(T, 1), mail("held@x"));
    b.deliver(repeat, mail("held@x"));
    b.deliver(gone, null);
    b.deliver(bad, mail("bad@x"));
    // No Message-ID to know it by: if its waiting row stayed, every later pull would take it again.
    b.deliver(good, mail());
    await b.object.ping();
    reads.length = 0;
    await b.object.ping();
    // Once a pull each, though the page of D1 rows names them again.
    expect(reads).toEqual([repeat, gone, bad, good].map((id) => `blob/${id}`));
    expect(b.rows("SELECT * FROM skipped")).toEqual([]);
    failing.storage = false;
    await b.object.ping();
    reads.length = 0;
    await b.object.ping();
    expect(reads).toEqual([]);
    expect(b.rows("SELECT delivery, reason FROM skipped ORDER BY delivery")).toEqual([
      { delivery: repeat, reason: "held-message-id" },
      { delivery: gone, reason: "no-blob" },
      { delivery: bad, reason: "unreadable" },
    ]);
    expect(b.rows("SELECT delivery FROM messages ORDER BY uid")).toEqual([
      { delivery: idAt(T, 1) },
      { delivery: good },
    ]);
    expect(b.rows("SELECT * FROM waiting")).toEqual([]);
  });

  test("a flag change is made to what the row holds, and one that changes nothing tells nobody", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("one@x"));
    await b.object.open("INBOX", "first");
    const set = async (change: "add" | "remove" | "replace", ...flags: string[]) => {
      await b.state.settled();
      b.told.length = 0;
      const now = await b.object.setFlags(1, change, flags);
      await b.state.settled();
      return [now, b.told.length];
    };
    expect(await set("add", "$Work", "\\Flagged")).toEqual([["$Work", "\\Flagged"], 1]);
    expect(await set("add", "$work", "\\Seen")).toEqual([["$Work", "\\Flagged", "\\Seen"], 1]);
    expect(await set("add", "\\Seen")).toEqual([["$Work", "\\Flagged", "\\Seen"], 0]);
    expect(await set("remove", "$WORK")).toEqual([["\\Flagged", "\\Seen"], 1]);
    expect(await set("remove", "\\Draft")).toEqual([["\\Flagged", "\\Seen"], 0]);
    expect(await set("replace", "\\Draft")).toEqual([["\\Draft"], 1]);
    expect(await set("replace", "\\Draft")).toEqual([["\\Draft"], 0]);
    await b.object.setFlags(1, "add", ["\\Deleted"]);
    await b.object.expunge([1]);
    expect(await set("add", "\\Answered")).toEqual([["\\Draft", "\\Deleted", "\\Answered"], 1]);
  });

  test("an empty expunge tells nobody, and a burst during a tell makes one more pass", async () => {
    const hold = { answer: async (): Promise<unknown> => true };
    const b = box(() => hold.answer());
    b.deliver(idAt(T, 1), mail("one@x"));
    await b.object.open("INBOX", "first");
    await b.object.open("INBOX", "second");
    await b.state.settled();
    b.told.length = 0;
    await b.object.expunge([]);
    await b.state.settled();
    expect(b.told).toEqual([]);
    const release = gate<unknown>();
    hold.answer = () => release.promise;
    await b.object.setFlags(1, "replace", ["\\Flagged"]);
    await b.object.setFlags(1, "replace", ["\\Seen"]);
    await b.object.setFlags(1, "replace", ["\\Draft"]);
    hold.answer = async () => true;
    release.open(true);
    await b.state.settled();
    // Two sessions, told in two passes for three changes.
    expect(b.told).toHaveLength(4);
    expect(b.rows("SELECT v FROM meta WHERE k = 'tell-owed'")).toEqual([]);
  });

  test("telling forgets a session that answers false, keeps one that rejects, and bounds one that never answers", async () => {
    const answers = new Map<string, () => Promise<unknown>>([
      ["forgotten", async () => false],
      ["rejecting", () => Promise.reject(new Error("refused"))],
      ["silent", () => new Promise(() => {})],
      ["healthy", async () => true],
    ]);
    const b = box(
      (name) => answers.get(name)?.() ?? Promise.resolve(true),
      undefined,
      true,
      held.ImapMailbox,
    );
    for (const name of answers.keys()) await b.object.open("INBOX", name);
    b.deliver(idAt(T, 1), mail("one@x"));
    await b.object.ping();
    const work = b.state.settled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(b.told.sort()).toEqual(["forgotten", "healthy", "rejecting", "silent"]);
    expect(pending("tell")).toEqual([{ ms: 10_000, reason: "no answer in 10 seconds" }]);
    expire("tell");
    await work;
    expect(b.rows("SELECT name FROM sessions ORDER BY name").map((r) => r["name"])).toEqual([
      "healthy",
      "rejecting",
      "silent",
    ]);
    expect(logged().filter((line) => line.includes("telling rejecting"))).toHaveLength(1);
    expect(logged().filter((line) => line.includes("telling silent"))).toHaveLength(1);
    expect(b.rows("SELECT v FROM meta WHERE k = 'tell-owed'")).toHaveLength(1);
  });

  test("the alarm tells what a commit left owed, and clears it", async () => {
    const b = box();
    await b.object.open("INBOX", "first");
    await b.object.open("INBOX", "second");
    // What a commit leaves behind when the object is evicted before its tell runs.
    b.state.mem.sql.exec("INSERT INTO meta (k, v) VALUES ('tell-owed', '1')");
    const woken: Mailbox = new ImapMailbox(b.state.ctx, b.env);
    await woken.alarm();
    await b.state.settled();
    expect(b.told.sort()).toEqual(["first", "second"]);
    expect(b.rows("SELECT v FROM meta WHERE k = 'tell-owed'")).toEqual([]);
  });

  test("a pull with an empty secret fails, and neither adds nor skips what waits", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("one@x"));
    const unset: Mailbox = new ImapMailbox(b.state.ctx, { ...b.env, BLOB_SECRET: "" });
    await expect(unset.ping()).rejects.toThrow();
    const taken = "SELECT delivery FROM messages UNION ALL SELECT delivery FROM skipped";
    expect(b.rows(taken)).toEqual([]);
    expect(await b.uids()).toEqual([1]);
  });

  test("the alarm sets the next alarm before a pull that throws, and logs the failure", async () => {
    const b = box();
    await b.object.open("INBOX", "first");
    b.state.alarm.at = null;
    const broken: Mailbox = new ImapMailbox(b.state.ctx, {
      ...b.env,
      MAIL_DB: {
        prepare: () => {
          throw new Error("D1 is out");
        },
      },
    });
    await broken.alarm();
    expect(b.state.alarm.at).not.toBeNull();
    expect(vi.mocked(console.error).mock.calls).toContainEqual([
      "imap mailbox: pull failed",
      expect.any(Error),
    ]);
  });

  test("the alarm pulls a delivery no ping announced, and sets no alarm when nobody is registered", async () => {
    const b = box();
    await b.object.open("INBOX", "first");
    b.deliver(idAt(T, 1), mail("one@x"));
    await b.object.alarm();
    await b.state.settled();
    expect(b.rows("SELECT uid FROM messages")).toHaveLength(1);
    expect(new Set(b.told)).toEqual(new Set(["first"]));
    const alone = box();
    alone.deliver(idAt(T, 1), mail("one@x"));
    await alone.object.alarm();
    expect(alone.state.alarm.at).toBeNull();
    expect(alone.rows("SELECT uid FROM messages")).toHaveLength(1);
  });

  test("bytes gives null for a UID never held and for a blob that is gone", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("one@x", "the body"));
    await b.object.ping();
    expect(new TextDecoder().decode((await b.object.bytes(1)) ?? new Uint8Array())).toContain(
      "the body",
    );
    expect(await b.object.bytes(99)).toBeNull();
    b.blobs.clear();
    expect(await b.object.bytes(1)).toBeNull();
  });

  test("held names 101 messages in one parameter, in the order named", async () => {
    const b = box();
    for (let i = 0; i < 101; i++) b.deliver(idAt(T + i, i), mail());
    await b.object.ping();
    const named = Array.from({ length: 101 }, (_, i) => 101 - i);
    const got = await b.object.held(named);
    expect(got.map((m) => m.uid)).toEqual(named);
    expect(got[0]?.internalDate).toEqual(new Date("2026-03-02T17:00:00.000Z"));
    // The wrapper refuses what Durable Object SQLite refuses, so held did not bind 101 parameters.
    expect(() => b.state.mem.sql.exec("SELECT 1", ...named)).toThrow("too many SQL variables");
  });

  test("only INBOX opens, and another name registers nobody", async () => {
    const b = box();
    expect(await b.object.open("Trash", "first")).toBeNull();
    expect(b.rows("SELECT name FROM sessions")).toEqual([]);
    expect(await b.object.open("INBOX", "first")).toMatchObject({ uidNext: 1, messages: [] });
  });

  test("UIDVALIDITY is kept by a woken object and greater in one made later", async () => {
    clock.set(Date.parse("2026-03-02T17:00:00Z"));
    const first = box();
    const before = (await first.object.open("INBOX", "s"))?.uidValidity;
    clock.set(Date.parse("2026-03-02T18:00:00Z"));
    const woken: Mailbox = new ImapMailbox(first.state.ctx, first.env);
    expect((await woken.open("INBOX", "s"))?.uidValidity).toBe(before);
    expect((await box().object.open("INBOX", "s"))?.uidValidity).toBeGreaterThan(Number(before));
  });
});

/** A world, and one connection past LOGIN and SELECT of one message. */
async function selected() {
  const w = world();
  w.deliver(idAt(T, 1), mail("one@x", "the body"));
  const client = await w.connect();
  await client.frame(LOGIN);
  await client.frame("b SELECT INBOX\r\n");
  await w.mailboxState.settled();
  return { w, client };
}

type Selected = Awaited<ReturnType<typeof selected>>;

/** The session names the mailbox holds. */
const registered = (w: Selected["w"]) =>
  [...w.mailboxState.mem.sql.exec("SELECT name FROM sessions")].map((r) => r["name"]);

describe("the session object", () => {
  test("saveState writes only the rows that differ, the buffer as a BLOB that reads back as binary text", () => {
    const log: string[] = [];
    const { ctx } = fakeState({ hex: "state" }, log);
    expect(readState(ctx.storage.sql)).toEqual(new Map());
    const stored = new Map<string, string>();
    const wanted: [string, string][] = [
      ["snapshot", "{}"],
      ["buffer", "caf\xe9"],
    ];
    expect(saveState(ctx.storage, stored, wanted)).toEqual(wanted);
    log.length = 0;
    expect(saveState(ctx.storage, stored, wanted)).toEqual([]);
    expect(log).toEqual([]);
    expect(
      saveState(ctx.storage, stored, [
        ["snapshot", "{}"],
        ["buffer", ""],
      ]),
    ).toEqual([["buffer", ""]]);
    expect(readState(ctx.storage.sql)).toEqual(
      new Map([
        ["snapshot", "{}"],
        ["buffer", ""],
      ]),
    );
  });

  test("a string frame is read as its UTF-8 octets, and a binary frame as it is", () => {
    expect([...frameBytes("é")]).toEqual([0xc3, 0xa9]);
    expect([...frameBytes(Uint8Array.of(0xe9).buffer)]).toEqual([0xe9]);
  });

  test("a reply is saved before it is sent", async () => {
    const client = await world().connect();
    client.own.length = 0;
    await client.frame(LOGIN);
    expect(client.own.at(-1)).toBe("send");
    expect(client.own.indexOf("send")).toBeGreaterThan(client.own.lastIndexOf("write"));
    expect(client.own.filter((entry) => entry === "write").length).toBeGreaterThan(0);
  });

  test("frame 101 to one instance before login closes with 1000 and ends the session", async () => {
    const client = await world().connect();
    for (let j = 0; j < 100; j++) await client.frame("n NOOP\r\n");
    expect(client.server.closes).toEqual([]);
    await client.frame("n NOOP\r\n");
    expect(client.server.closes).toEqual([1000]);
    expect(client.own.at(-1)).toBe("deleteAll");
    expect(client.own.filter((entry) => entry === "send")).toHaveLength(101);
  });

  test("the alarm closes a silent login without a word, logs out a silent session with BYE, and leaves one in IDLE", async () => {
    clock.set(T);
    const w = world();
    const silent = await w.connect();
    expect(silent.state.alarm.at).toBe(T + 60_000);
    const loggedIn = await w.connect();
    await loggedIn.frame(LOGIN);
    expect(loggedIn.state.alarm.at).toBe(T + 1_800_000);
    const idle = await w.connect();
    await idle.frame(LOGIN);
    await idle.frame("b SELECT INBOX\r\n");
    await idle.frame("c IDLE\r\n");
    expect(idle.state.alarm.at).toBeNull();
    await new ImapSession(fakeState({ hex: "blank" }).ctx, w.env()).alarm();
    for (const client of [silent, loggedIn, idle]) await client.object.alarm();
    expect(silent.server.closes).toEqual([1000]);
    expect(silent.server.text()).not.toContain("BYE");
    expect(silent.own.at(-1)).toBe("deleteAll");
    expect(loggedIn.server.text()).toMatch(/\* BYE Autologout\r\n$/);
    expect(loggedIn.server.closes).toEqual([1000]);
    expect(loggedIn.own.at(-1)).toBe("deleteAll");
    expect(idle.server.closes).toEqual([]);
    expect(idle.own).not.toContain("deleteAll");
  });

  test.each<[string, number | undefined, (s: Selected) => Promise<void>]>([
    ["LOGOUT", 1000, ({ client }) => client.frame("c LOGOUT\r\n")],
    [
      "a client close",
      undefined,
      ({ client }) => client.object.webSocketClose(client.server.socket),
    ],
    [
      "a socket error",
      undefined,
      ({ client }) => client.object.webSocketError(client.server.socket),
    ],
    ["a fatal line", 1000, ({ client }) => client.frame("x".repeat(70_000))],
    [
      "a store failure",
      1011,
      ({ w, client }) => {
        const real = w.swap.reach;
        w.swap.reach = (id) => ({
          ...real(id),
          bytes: () => Promise.reject(new Error("no answer")),
        });
        return client.frame("c FETCH 1 (BODY[])\r\n");
      },
    ],
    [
      "a failed save",
      1011,
      ({ client }) => {
        client.state.mem.hook.refuse = (sql) => sql.startsWith("INSERT INTO state");
        return client.frame("c NOOP\r\nd SELECT INBOX\r\n");
      },
    ],
  ])(
    "%s ends the session: the mailbox forgets it, then its state is deleted",
    async (_name, code, ending) => {
      const s = await selected();
      const forgets: [string, string][] = [];
      const real = s.w.mailbox();
      s.w.swap.reach = (id) => ({
        forget: async (session) => {
          forgets.push([id, session]);
          s.client.own.push("forget");
          await real.forget(session);
        },
      });
      await ending(s);
      expect(forgets).toEqual([[`name:${MAILBOX}`, s.client.hex]]);
      expect(s.client.own.slice(-2)).toEqual(["forget", "deleteAll"]);
      expect(s.client.server.closes).toEqual([code]);
      expect(registered(s.w)).toEqual([]);
    },
  );

  test("a save past 2 MB closes with 1011", async () => {
    const w = world();
    const client = await w.connect();
    await client.frame(LOGIN);
    // 100,000 scattered flags: past 2 MB of saved view.
    const messages = Array.from({ length: 100_000 }, (_, i) => ({
      uid: i * 2 + 1,
      flags: ["\\Seen"],
      internalDate: new Date("2026-03-02T17:00:00Z"),
      size: 1,
    }));
    w.swap.mailbox = { open: async () => ({ uidValidity: 1, uidNext: 200_001, messages }) };
    await client.frame("b SELECT INBOX\r\n");
    expect(client.server.closes).toEqual([1011]);
    expect(client.own.at(-1)).toBe("deleteAll");
  });

  test("a forget that rejects is logged, and the state is still deleted", async () => {
    const { w, client } = await selected();
    w.swap.mailbox = { forget: () => Promise.reject(new Error("no answer")) };
    await client.object.webSocketClose(client.server.socket);
    expect(vi.mocked(console.error).mock.calls).toContainEqual([
      "imap session: forget failed",
      expect.any(Error),
    ]);
    expect(client.own.at(-1)).toBe("deleteAll");
  });

  test.each(["answers", "fails"])(
    "a store call that %s after the session ended saves and sends nothing",
    async (finish) => {
      const { w, client } = await selected();
      const late = gate<Uint8Array>();
      w.swap.mailbox = { bytes: () => late.promise };
      const sent = client.server.frames.length;
      const receiving = client.frame("c FETCH 1 (BODY[])\r\n");
      await client.object.webSocketClose(client.server.socket);
      client.own.length = 0;
      client.server.closes.length = 0;
      if (finish === "answers") late.open(new TextEncoder().encode("late"));
      else late.fail(new Error("late"));
      await receiving;
      expect(client.own).toEqual([]);
      expect(client.server.frames.length).toBe(sent);
      expect(client.server.closes).toEqual([]);
    },
  );

  test("changed answers false with no socket or no snapshot, closing any socket, and true once it told its client", async () => {
    const w = world();
    expect(await new ImapSession(fakeState({ hex: "empty" }).ctx, w.env()).changed()).toBe(false);
    const unsaved = fakeState({ hex: "unsaved" });
    const closes: (number | undefined)[] = [];
    unsaved.ctx.acceptWebSocket({ send: () => {}, close: (code) => void closes.push(code) });
    expect(await new ImapSession(unsaved.ctx, w.env()).changed()).toBe(false);
    expect(closes).toEqual([1000]);
    const { w: live, client } = await selected();
    await client.frame("c IDLE\r\n");
    live.deliver(idAt(T + 1, 2), mail("two@x"));
    await live.mailbox().open("INBOX", "someone");
    const before = client.server.text().length;
    expect(await client.object.changed()).toBe(true);
    expect(client.server.text().slice(before)).toContain("EXISTS");
  });

  test("the session's store lists INBOX alone, and refuses any other name without closing", async () => {
    const client = await world().connect();
    await client.frame(LOGIN);
    await client.frame('b LIST "" "*"\r\n');
    expect(client.server.text().match(/\* LIST .*\r\n/g)).toEqual(['* LIST () "/" "INBOX"\r\n']);
    await client.frame("c SELECT Trash\r\n");
    expect(client.server.text()).toContain("c NO");
    expect(client.server.closes).toEqual([]);
  });

  test("a connection needs a client address, and a login after waking is checked against the one stored", async () => {
    const w = world();
    const object = new ImapSession(fakeState({ hex: "no-address" }).ctx, w.env());
    expect((await object.fetch(new Request("https://mail.example/imap"))).status).toBe(400);
    const blank = new Request("https://mail.example/imap", { headers: { "X-Client-Address": "" } });
    expect((await object.fetch(blank)).status).toBe(400);
    const client = await w.connect("198.51.100.44");
    expect(client.response.status).toBe(101);
    await client.frame('a LOGIN sean@rafters.studio "wrong"\r\n', client.evict());
    expect(login).toHaveBeenLastCalledWith("sean@rafters.studio", "wrong", "198.51.100.44");
  });
});

/** A mail app with three messages selected, all marked deleted. */
async function allMarked() {
  const w = world();
  for (let i = 0; i < 3; i++) w.deliver(idAt(T + i, i), mail(`${i}@x`));
  const c = await w.connect();
  await c.frame(LOGIN);
  await c.frame("b SELECT INBOX\r\n");
  await c.frame("c STORE 1:3 +FLAGS.SILENT (\\Deleted)\r\n");
  await w.mailboxState.settled();
  /** One command, what answered it, and the tells it started waited for. */
  const say = async (command: string): Promise<string> => {
    const from = c.server.text().length;
    await c.frame(`${command}\r\n`);
    const reply = c.server.text().slice(from);
    await w.mailboxState.settled();
    return reply;
  };
  return { w, say };
}

describe("what the mailbox holds when it removes decides", () => {
  test.each([
    ["EXPUNGE", "EXPUNGE"],
    ["UID EXPUNGE 1:3", "UID EXPUNGE"],
  ])(
    "a mark taken off after the sync of %s keeps the message, with no EXPUNGE line for it",
    async (command, completed) => {
      const { w, say } = await allMarked();
      // The session has synced and picked its UIDs; the mark goes before they reach the mailbox.
      w.swap.mailbox.expunge = async (uids) => {
        await w.mailbox().setFlags(2, "replace", []);
        return w.mailbox().expunge(uids);
      };
      expect(await say(`e ${command}`)).toBe(
        `* 1 EXPUNGE\r\n* 2 EXPUNGE\r\ne OK ${completed} completed\r\n`,
      );
      expect(await say("f NOOP")).toBe("* 1 FETCH (FLAGS ())\r\nf OK NOOP completed\r\n");
    },
  );

  test("a message another app expunged first is reported at the next sync", async () => {
    const { w, say } = await allMarked();
    w.swap.mailbox.expunge = async (uids) => {
      await w.mailbox().expunge([2]);
      return w.mailbox().expunge(uids);
    };
    expect(await say("e EXPUNGE")).toBe("* 1 EXPUNGE\r\n* 2 EXPUNGE\r\ne OK EXPUNGE completed\r\n");
    expect(await say("f NOOP")).toBe("* 1 EXPUNGE\r\nf OK NOOP completed\r\n");
  });

  test("CLOSE removes what is still marked, and says only that it completed", async () => {
    const { say } = await allMarked();
    expect(await say("e CLOSE")).toBe("e OK CLOSE completed\r\n");
    expect(await say("f SELECT INBOX")).toContain("* 0 EXISTS\r\n");
  });
});
