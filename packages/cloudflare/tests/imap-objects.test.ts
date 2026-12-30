// The mailbox and session objects' own rules, on node:sqlite behind their structural types
// (imap-world.ts), which refuses more than 100 parameters and 2 MB values as Durable Object SQLite does.
// What a mail app sees of these objects is in imap.feature.
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readState, saveState } from "../src/imap-objects.ts";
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
const logged = () => vi.mocked(console.error).mock.calls.map((line) => line.join(" "));

describe("the mailbox object", () => {
  test("UIDs rise and an expunged UID is never given again", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("one@x"));
    b.deliver(idAt(T + 1, 2), mail("two@x"));
    await b.object.ping();
    expect(await b.uids()).toEqual([1, 2]);
    await b.object.setFlags(2, "replace", ["\\Deleted"]);
    // Asked for both, it removes the one marked, and says so.
    expect(await b.object.expunge([1, 2])).toEqual([2]);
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

  test("a message with no Message-ID, one over 998 octets, or no real Date is always added", async () => {
    const b = box();
    const each = [
      mail(),
      mail(`${"a".repeat(1000)}@x`),
      mail("undated@x", "hello", null),
      mail("impossible@x", "hello", "30 Feb 2026 17:00:00 +0000"),
    ];
    for (const [i, message] of [...each, ...each].entries()) b.deliver(idAt(T + i, i), message);
    await b.object.ping();
    expect(await b.uids()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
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
    expect(logged()).toEqual([
      `imap mailbox: delivery ${idAt(T, 1)}: Error`,
      `imap mailbox: skipped delivery ${idAt(T, 1)}: unreadable`,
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
    // A Sent copy and its retry, known by the Message-ID alone, which the waiting row has to remember.
    b.deliver(idAt(T, 1), mail("held@x"), "submission");
    b.deliver(repeat, mail("held@x", "hello", "Mon, 2 Mar 2026 17:00:01 +0000"), "submission");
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
    expect(logged().at(-1)).toBe(`imap mailbox: delivery ${good} waits for storage: Error`);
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
    expect(logged()).toEqual([
      "imap mailbox: telling rejecting failed: Error",
      "imap mailbox: telling silent failed: Error",
    ]);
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
      "imap mailbox: pull failed: Error",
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

  test("a reply is saved before it is sent", async () => {
    const client = await world().connect();
    client.own.length = 0;
    await client.frame(LOGIN);
    expect(client.own.at(-1)).toBe("send");
    expect(client.own.indexOf("send")).toBeGreaterThan(client.own.lastIndexOf("write"));
    expect(client.own.filter((entry) => entry === "write").length).toBeGreaterThan(0);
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
    // A login service that is down lets nobody in: the connection closes, and the app tries again.
    login.mockRejectedValueOnce(new Error("the login service is down"));
    await client.frame('b LOGIN sean@rafters.studio "correct horse"\r\n', client.evict());
    expect(client.server.text()).not.toContain("b OK");
    expect(client.server.closes).toEqual([1011]);
  });
});
