// Erasing's logic (FR-MAIL-053): the rules of the batch, the alarm and the sweep that the scenarios in
// tests/workerd/erase.feature do not show, on node:sqlite and in memory.
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { d1Deliveries } from "../src/d1.ts";
import { messageIdHash } from "../src/keys.ts";
import { r2Blobs } from "../src/r2.ts";
import { clock } from "./clock.ts";
import { box, idAt, ImapMailbox, mail, MAILBOX, type Mailbox } from "./imap-world.ts";

const T = 0x019cafbf0000 + 600_000 + 1000;
/** 35 minutes 10 seconds. */
const WINDOW = 2_110_000;
const DUE = T + WINDOW;

beforeEach(() => {
  clock.set(T);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  clock.reset();
  vi.restoreAllMocks();
});

type Box = ReturnType<typeof box>;

/** A mailbox holding `n` messages, the first `expunged` of them expunged at T. */
async function filled(n: number, expunged = n): Promise<Box> {
  const b = box();
  for (let i = 0; i < n; i++) b.deliver(idAt(T + i, i), mail(`${i}@x`));
  await b.object.ping();
  // Every one is marked, so a test may expunge the rest later.
  for (let uid = 1; uid <= n; uid++) await b.object.setFlags(uid, "replace", ["\\Deleted"]);
  await b.object.expunge(Array.from({ length: expunged }, (_, i) => i + 1));
  return b;
}

const count = (b: Box, sql: string): number => Number(b.rows(sql)[0]?.["n"]);
const erased = (b: Box) => count(b, "SELECT COUNT(*) AS n FROM messages WHERE erased = 1");
const deliveries = (b: Box) =>
  Number(b.db.prepare("SELECT COUNT(*) AS n FROM deliveries").get()?.["n"]);

describe("the alarm's due time", () => {
  test("an expunge arms the window's end, and a repeat does not push it out", async () => {
    const b = await filled(1);
    expect(b.state.alarm.at).toBe(DUE);
    clock.set(T + 1000);
    await b.object.expunge([1]);
    expect(b.rows("SELECT expunged_at FROM messages")).toEqual([{ expunged_at: T }]);
    expect(b.state.alarm.at).toBe(DUE);
  });

  test("a run with nothing due leaves no alarm but the erase's own", async () => {
    const b = await filled(1, 0);
    b.state.alarm.at = null;
    await b.object.alarm();
    expect(b.state.alarm.at).toBeNull();
    await b.object.expunge([1]);
    b.state.alarm.at = null;
    await b.object.alarm();
    expect(b.state.alarm.at).toBe(DUE);
    expect(erased(b)).toBe(0);
  });

  test("a session registering beside an erase alarm keeps the 300 s chain, and a sooner alarm stays", async () => {
    const b = await filled(1);
    await b.object.open("INBOX", "reader");
    expect(b.state.alarm.at).toBe(T + 300_000);
    b.state.alarm.at = T + 5;
    await b.object.open("INBOX", "second");
    expect(b.state.alarm.at).toBe(T + 5);
  });

  test("a rule pushes the alarm to its end, and clearing it moves the alarm back in", async () => {
    const b = await filled(1, 0);
    const end = DUE + 31_536_000_000;
    await b.object.setRetention(end);
    await b.object.expunge([1]);
    expect(b.state.alarm.at).toBe(end);
    clock.set(DUE);
    await b.object.alarm();
    expect(erased(b)).toBe(0);
    expect(b.state.alarm.at).toBe(end);
    await b.object.setRetention(null);
    expect(b.state.alarm.at).toBe(DUE);
    await b.object.alarm();
    expect(erased(b)).toBe(1);
  });

  test("a rule with no finite end is refused, and the earlier rule stays", async () => {
    const b = await filled(1, 0);
    const end = DUE + 31_536_000_000;
    await b.object.setRetention(end);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(b.object.setRetention(bad)).rejects.toThrow(RangeError);
    }
    await b.object.expunge([1]);
    clock.set(DUE);
    await b.object.alarm();
    expect(erased(b)).toBe(0);
    expect(b.state.alarm.at).toBe(end);
  });

  test("the window and the batch can be shortened by their bindings", async () => {
    const b = await filled(2, 0);
    const object: Mailbox = new ImapMailbox(b.state.ctx, {
      ...b.env,
      ERASE_WINDOW_MS: "0",
      ERASE_BATCH: "1",
    });
    await object.expunge([1, 2]);
    expect(b.state.alarm.at).toBe(T);
    await object.alarm();
    expect(erased(b)).toBe(1);
    expect(b.state.alarm.at).toBe(T + 1);
  });
});

describe("a batch", () => {
  test.each(["D1 delete", "R2 delete", "marking"])(
    "one that fails at the %s stays due in 30 s, and runs again from the start",
    async (step) => {
      const b = await filled(2);
      const calls: string[] = [];
      const failing = { on: true };
      const prepare = b.d1.prepare;
      // The alarm as it stood at each D1 query of the run.
      const alarms: (number | null)[] = [];
      b.env.MAIL_DB = {
        prepare: (sql) => {
          alarms.push(b.state.alarm.at);
          if (sql.startsWith("DELETE")) {
            calls.push("D1");
            if (failing.on && step === "D1 delete") throw new Error("D1 is out");
          }
          return prepare(sql);
        },
      };
      const remove = b.env.MAIL_BLOBS.delete;
      b.env.MAIL_BLOBS.delete = async (keys) => {
        calls.push("R2");
        if (failing.on && step === "R2 delete") throw new Error("R2 is out");
        await remove(keys);
      };
      b.state.mem.hook.refuse = (sql) => {
        if (!sql.startsWith("UPDATE messages SET erased")) return false;
        calls.push("mark");
        return failing.on && step === "marking";
      };
      clock.set(DUE);
      await b.object.alarm();
      expect(erased(b)).toBe(0);
      expect(b.state.alarm.at).toBe(DUE + 30_000);
      // Set before the pull and the batch touch D1, so a kill from there on resumes too.
      expect(alarms.length).toBeGreaterThan(0);
      expect(new Set(alarms)).toEqual(new Set([DUE + 30_000]));
      calls.length = 0;
      failing.on = false;
      clock.set(DUE + 30_000);
      await b.object.alarm();
      expect(calls).toEqual(["D1", "R2", "mark"]);
      expect([erased(b), deliveries(b), b.blobs.size]).toEqual([2, 0, 0]);
    },
  );

  test("names at most 500 messages, a full one setting the next alarm at once", async () => {
    const b = await filled(501);
    clock.set(DUE + 501);
    await b.object.alarm();
    expect(erased(b)).toBe(500);
    expect(b.state.alarm.at).toBe(DUE + 502);
    await b.object.alarm();
    expect([erased(b), deliveries(b), b.blobs.size]).toEqual([501, 0, 0]);
  });

  test("an object a live message still names is not deleted", async () => {
    const b = await filled(2, 1);
    b.state.mem.sql.exec("UPDATE messages SET blob = ?", `blob/${idAt(T + 1, 1)}`);
    clock.set(DUE);
    await b.object.alarm();
    expect(erased(b)).toBe(1);
    expect(b.blobs.has(`blob/${idAt(T + 1, 1)}`)).toBe(true);
    expect(await b.object.bytes(1)).toBeNull();
    expect(await b.object.bytes(2)).not.toBeNull();
  });

  test("the blob store gives R2 at most 1,000 keys a call", async () => {
    const sizes: number[] = [];
    const blobs = r2Blobs({
      put: async () => {},
      delete: async (keys) => void sizes.push([keys].flat().length),
    });
    await blobs.erase(Array.from({ length: 2500 }, (_, i) => `key-${i}`));
    expect(sizes).toEqual([1000, 1000, 500]);
  });
});

/** A second row for bytes the mailbox has seen, as receiving records it once the first row is gone. */
const redeliver = (b: Box, id: string, blob: string) =>
  b.db
    .prepare("INSERT INTO deliveries (id, blob, mailbox, received_at, via) VALUES (?, ?, ?, ?, ?)")
    .run(id, blob, MAILBOX, "2026-03-02T17:00:00.000Z", "cloudflare");

describe("work found by a pull", () => {
  test.each(["no session", "a session"])(
    "falls due during the alarm, and with %s a failed delete is retried in 30 s",
    async (who) => {
      const b = box();
      b.deliver(idAt(T, 1), mail("held@x"));
      await b.object.ping();
      if (who === "a session") await b.object.register("reader");
      b.deliver(idAt(T + 1, 2), mail("held@x", "other bytes"));
      b.env.MAIL_BLOBS.delete = async () => {
        throw new Error("R2 is out");
      };
      // The runtime has no alarm set while one is running.
      b.state.alarm.at = null;
      await b.object.alarm();
      expect(b.state.alarm.at).toBe(T + 30_000);
    },
  );

  test.each(["ping", "open"])("is armed by %s even when the pull then fails", async (call) => {
    const b = box();
    b.deliver(idAt(T, 1), mail("held@x"));
    await b.object.ping();
    const later = idAt(T + 2, 3);
    b.deliver(idAt(T + 1, 2), mail("held@x", "other bytes"));
    b.deliver(later, mail("later@x"));
    b.state.mem.hook.refuse = (sql, values) =>
      sql.startsWith("SELECT 1 FROM messages WHERE delivery") && values.includes(later);
    b.state.alarm.at = null;
    const pulled = call === "ping" ? b.object.ping() : b.object.open("INBOX", "reader");
    await expect(pulled).rejects.toThrow("refused");
    expect(b.state.alarm.at).toBe(T);
  });
});

test("the delivery log says how many rows went", async () => {
  const b = box();
  b.deliver(idAt(T, 1), mail("one@x"));
  b.deliver(idAt(T + 1, 2), mail("two@x"));
  const log = d1Deliveries(b.d1);
  expect(await log.erase([idAt(T, 1), idAt(T + 1, 2), idAt(T + 2, 3)])).toBe(2);
  expect(await log.erase([idAt(T, 1)])).toBe(0);
});

describe("the sweep", () => {
  test("an erased message with no Message-ID is known by its blob key, and does not come back", async () => {
    const b = box();
    const first = idAt(T, 1);
    b.deliver(first, mail());
    await b.object.ping();
    await b.object.setFlags(1, "replace", ["\\Deleted"]);
    await b.object.expunge([1]);
    clock.set(DUE);
    await b.object.alarm();
    // The same bytes again: receiving writes them under the same key and records a new row.
    b.blobs.set(`blob/${first}`, mail());
    redeliver(b, idAt(DUE, 2), `blob/${first}`);
    await b.object.ping();
    expect(b.rows("SELECT uid FROM messages")).toHaveLength(1);
    expect(b.rows("SELECT reason FROM skipped")).toEqual([{ reason: "held-message-id" }]);
    await b.object.alarm();
    expect([deliveries(b), b.blobs.size]).toEqual([0, 0]);
    expect(b.rows("SELECT * FROM skipped")).toEqual([]);
  });

  test("a skipped repeat of a held message loses its row and object at once", async () => {
    const b = box();
    b.deliver(idAt(T, 1), mail("held@x"));
    b.deliver(idAt(T + 1, 2), mail("held@x", "other bytes"));
    await b.object.ping();
    expect(b.state.alarm.at).toBe(T);
    await b.object.alarm();
    expect(b.rows("SELECT * FROM skipped")).toEqual([]);
    expect(deliveries(b)).toBe(1);
    expect([...b.blobs.keys()]).toEqual([`blob/${idAt(T, 1)}`]);
    expect(await b.uids()).toEqual([1]);
  });

  test("a repeat whose object an erase has just taken is known by its key, and is swept", async () => {
    const b = box();
    const first = idAt(T, 1);
    b.deliver(first, mail("one@x"));
    await b.object.ping();
    await b.object.setFlags(1, "replace", ["\\Deleted"]);
    await b.object.expunge([1]);
    clock.set(DUE);
    await b.object.alarm();
    // Its row lands, and the batch that was running has deleted the object it put.
    redeliver(b, idAt(DUE, 2), `blob/${first}`);
    await b.object.ping();
    // Its bytes were never read, so the hash is the one the held message has.
    expect(b.rows("SELECT reason, mid_hash FROM skipped")).toEqual([
      { reason: "held-message-id", mid_hash: await messageIdHash("secret", MAILBOX, "one@x") },
    ]);
    await b.object.alarm();
    expect(deliveries(b)).toBe(0);
    // So the next delivery of the same bytes records a row of its own, and is swept too.
    b.blobs.set(`blob/${first}`, mail("one@x"));
    redeliver(b, idAt(DUE, 3), `blob/${first}`);
    await b.object.ping();
    await b.object.alarm();
    expect([deliveries(b), b.blobs.size]).toEqual([0, 0]);
    expect(b.rows("SELECT * FROM skipped")).toEqual([]);
  });

  test("a delivery that failed to read is not swept", async () => {
    const b = box();
    const [gone, failing, bad] = [idAt(T, 1), idAt(T + 1, 2), idAt(T + 2, 3)];
    const get = b.env.MAIL_BLOBS.get;
    b.env.MAIL_BLOBS.get = async (key) => {
      if (key === `blob/${failing}`) throw new Error("R2 is out");
      return get(key);
    };
    b.state.mem.hook.refuse = (sql, values) =>
      sql.includes("INTO messages") && values.includes(bad);
    b.deliver(gone, null);
    b.deliver(failing, mail("failing@x"));
    b.deliver(bad, mail("bad@x"));
    await b.object.ping();
    await b.object.alarm();
    expect(deliveries(b)).toBe(3);
    expect(b.rows("SELECT delivery FROM skipped ORDER BY delivery")).toEqual([
      { delivery: gone },
      { delivery: bad },
    ]);
    expect(b.rows("SELECT delivery FROM waiting")).toEqual([{ delivery: failing }]);
    expect([...b.blobs.keys()]).toEqual([`blob/${failing}`, `blob/${bad}`]);
  });
});
