// The mailbox and session objects' own rules, on node:sqlite behind their structural types
// (imap-world.ts), which refuses more than 100 parameters and 2 MB values as Durable Object SQLite does.
// What a mail app sees of these objects on workerd is in workerd/imap.feature.
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { frameBytes, readState, saveState, sendFrames } from "../src/imap-objects.ts";
import { clock } from "./clock.ts";
import { expire, pending } from "./deadline.ts";
import {
  box,
  fakeSocket,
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
    await b.object.expunge([2]);
    b.deliver(idAt(T + 2, 3), mail("held@x"));
    b.deliver(idAt(T + 3, 4), mail("gone@x"));
    await b.object.ping();
    expect(b.rows("SELECT uid FROM messages")).toHaveLength(2);
    expect(b.rows("SELECT delivery, reason, message_id FROM skipped ORDER BY delivery")).toEqual([
      { delivery: idAt(T + 2, 3), reason: "held-message-id", message_id: "held@x" },
      { delivery: idAt(T + 3, 4), reason: "held-message-id", message_id: "gone@x" },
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
    expect(b.rows("SELECT message_id FROM messages WHERE message_id IS NOT NULL")).toEqual([]);
    expect(b.rows("SELECT * FROM skipped")).toEqual([]);
  });

  test("a delivery with no blob, and a row whose insert throws, are skipped by name and stop nothing", async () => {
    const b = box();
    b.state.mem.hook.refuse = (sql, values) =>
      sql.includes("INTO messages") && values.includes(idAt(T + 1, 2));
    b.deliver(idAt(T, 1), null);
    b.deliver(idAt(T + 1, 2), mail("bad@x"));
    b.deliver(idAt(T + 2, 3), mail("after@x"));
    await b.object.ping();
    expect(b.rows("SELECT delivery, reason FROM skipped ORDER BY delivery")).toEqual([
      { delivery: idAt(T, 1), reason: "no-blob" },
      { delivery: idAt(T + 1, 2), reason: "unreadable" },
    ]);
    expect(b.rows("SELECT delivery FROM messages")).toEqual([{ delivery: idAt(T + 2, 3) }]);
    expect(logged().filter((line) => line.includes("skipped delivery"))).toHaveLength(2);
  });

  test("a ping during a pull runs one more pull, and no row is added twice", async () => {
    const b = box();
    const blob = gate();
    b.hold.blob = () => blob.promise;
    b.deliver(idAt(T, 1), mail());
    const first = b.object.ping();
    const second = b.object.ping();
    // This row commits while the first pull waits on R2.
    b.deliver(idAt(T + 1, 2), mail());
    const third = b.object.ping();
    blob.open();
    await Promise.all([first, second, third]);
    expect(b.rows("SELECT delivery FROM messages ORDER BY delivery")).toEqual([
      { delivery: idAt(T, 1) },
      { delivery: idAt(T + 1, 2) },
    ]);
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
    await b.object.setFlags(1, ["\\Flagged"]);
    await b.object.setFlags(1, ["\\Seen"]);
    await b.object.setFlags(1, ["\\Draft"]);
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

  test("sendFrames sends at most 1 MiB a frame, in order, and frameBytes reads a string as UTF-8", () => {
    const { socket, frames, text } = fakeSocket();
    const reply = Uint8Array.from({ length: 2.5 * 1024 * 1024 }, (_, i) => i % 251);
    sendFrames(socket, reply);
    expect(frames.map((f) => f.length)).toEqual([1024 * 1024, 1024 * 1024, 512 * 1024]);
    expect(Buffer.compare(Buffer.from(text(), "latin1"), reply)).toBe(0);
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

  test("the count of frames before login is in memory: 100 to an instance pass, and frame 101 closes with 1000", async () => {
    const client = await world().connect();
    client.own.length = 0;
    for (let j = 0; j < 100; j++) await client.frame("n NOOP\r\n");
    const woken = client.evict();
    for (let j = 0; j < 100; j++) await client.frame("n NOOP\r\n", woken);
    expect(client.own.filter((entry) => entry === "write")).toEqual([]);
    expect(client.server.closes).toEqual([]);
    await client.frame("n NOOP\r\n", woken);
    expect(client.server.closes).toEqual([1000]);
    expect(client.own.at(-1)).toBe("deleteAll");
    expect(client.own.filter((entry) => entry === "send")).toHaveLength(200);
  });

  test("the alarm closes a session that has not logged in, and leaves any other", async () => {
    const w = world();
    const silent = await w.connect();
    expect(silent.state.alarm.at).not.toBeNull();
    const loggedIn = await w.connect();
    await loggedIn.frame(LOGIN);
    // Logging in deletes the alarm; one already due must still find the session logged in.
    expect(loggedIn.state.alarm.at).toBeNull();
    await new ImapSession(fakeState({ hex: "blank" }).ctx, w.env()).alarm();
    await loggedIn.object.alarm();
    await silent.object.alarm();
    expect(silent.server.closes).toEqual([1000]);
    expect(silent.own.at(-1)).toBe("deleteAll");
    expect(loggedIn.server.closes).toEqual([]);
    expect(loggedIn.own).not.toContain("deleteAll");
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

  test("a woken session's store reads its view from, and expunges in, its account's mailbox", async () => {
    const { w, client } = await selected();
    const woken = client.evict();
    await client.frame("c STORE 1 +FLAGS.SILENT (\\Deleted)\r\nd EXPUNGE\r\n", woken);
    expect(client.server.text()).toContain("* 1 EXPUNGE\r\nd OK");
    expect([...w.mailboxState.mem.sql.exec("SELECT uid, expunged FROM messages")]).toEqual([
      { uid: 1, expunged: 1 },
    ]);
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
