// Saving and resuming a session (FR-MAIL-033): the rules of snapshot() and of resume that the session
// object's scenarios do not show.
import { expect, test, vi } from "vite-plus/test";
import { createImapSession, type ImapSession, type ImapStore } from "../../src/imap/index.ts";
import { binary } from "../../src/read/index.ts";
import { golden, latin1, NAMES, record, scriptOf } from "./record.ts";
import { memoryStore } from "./store.ts";

// Resuming after every byte of a 70,000 byte line takes seconds.
vi.setConfig({ testTimeout: 60_000 });

const LOGIN = 'L1 LOGIN sean@rafters.studio "pa ss\\"word"\r\n';

/** A session past LOGIN and the given commands, over `store`. */
async function after(store: ImapStore, ...lines: string[]): Promise<ImapSession> {
  const session = createImapSession({ store });
  for (const line of [LOGIN, ...lines]) await session.receive(latin1(line));
  return session;
}

/** A store whose INBOX is `count` messages, each with the flags given for it. */
function shaped(flags: (i: number) => string[], count: number): ImapStore {
  const messages = Array.from({ length: count }, (_, i) => ({
    uid: i + 1,
    flags: flags(i),
    internalDate: new Date(0),
    size: 1,
  }));
  return {
    ...memoryStore(),
    open: async () => ({ uidValidity: 1, uidNext: count + 1, messages }),
  };
}

test.each(NAMES)(
  "resuming after every step of the %s golden gives the same bytes",
  async (name) => {
    const entries = golden(name);
    expect(await record(scriptOf(entries), false, true)).toEqual(entries);
    expect(await record(scriptOf(entries), true, true)).toEqual(entries);
  },
);

test("a flag the client was told comes from the snapshot, not the store", async () => {
  const store = memoryStore();
  const saved = (
    await after(store, "S1 SELECT INBOX\r\n", "S2 STORE 2 +FLAGS (\\Seen)\r\n")
  ).snapshot();
  await store.setFlags("acct-sean", "INBOX", 2, "replace", ["\\Flagged"]);
  await store.setFlags("acct-sean", "INBOX", 3, "replace", ["\\Answered"]);
  const resumed = createImapSession({ store, resume: saved });
  await resumed.changed();
  expect(binary(await resumed.receive(latin1("S3 NOOP\r\n")))).toBe(
    "* 2 FETCH (FLAGS (\\Flagged))\r\n* 3 FETCH (FLAGS (\\Answered))\r\nS3 OK NOOP completed\r\n",
  );
});

test("no part of a password reaches a snapshot, however the login is split", async () => {
  const user = "sean@rafters.studio";
  const secret = 'pa ss"word';
  const logins = [
    LOGIN,
    `L0 LOGOUT\r\n${LOGIN}`,
    `L1 LOGIN {${user.length}}\r\n${user} {${secret.length}}\r\n${secret}\r\n`,
    `L1 LOGIN {${user.length}+}\r\n${user} {${secret.length}+}\r\n${secret}\r\n`,
    `L1 LOGIN ${user} "pa ss\\"word${"x".repeat(70_000)}`,
    `L1 LOGIN ${user} {${secret.length}}\r\n${secret}${"x".repeat(70_000)}`,
  ];
  for (const login of logins) {
    const session = createImapSession({ store: memoryStore() });
    for (const c of login) {
      await session.receive(latin1(c));
      const saved = session.snapshot();
      if (saved.phase.name === "not-authenticated") {
        expect(saved.buffer).toBe("");
        expect(saved.granted).toBe(0);
      }
      const written = JSON.stringify(saved);
      for (const part of ["pa ", "ss\\", "word"]) expect(written).not.toContain(part);
    }
    expect(session.snapshot().phase.name).not.toBe("not-authenticated");
  }
});

test("a snapshot of 100,000 messages is under 1 KiB unflagged and under 1 MiB with alternating flags", async () => {
  const size = async (store: ImapStore): Promise<number> =>
    JSON.stringify((await after(store, "S1 SELECT INBOX\r\n")).snapshot()).length;
  expect(await size(shaped(() => [], 100_000))).toBeLessThan(1 << 10);
  expect(await size(shaped((i) => (i % 2 === 0 ? ["\\Seen"] : []), 100_000))).toBeLessThan(1 << 20);
});

test("a resume whose store holds fewer messages than the snapshot names rejects every call", async () => {
  const store = memoryStore();
  const resume = (await after(store, "S1 SELECT INBOX\r\n")).snapshot();
  const resumed = createImapSession({ store: { ...store, held: async () => [] }, resume });
  await expect(resumed.receive(latin1("S2 NOOP\r\n"))).rejects.toThrow(RangeError);
  await expect(resumed.receive(latin1("S3 NOOP\r\n"))).rejects.toThrow(RangeError);
});

test("snapshot gives the state as of the last finished call", async () => {
  const store = memoryStore();
  const entered = Promise.withResolvers<void>();
  const open = Promise.withResolvers<void>();
  const session = await after({
    ...store,
    open: async (account, mailbox) => {
      entered.resolve();
      await open.promise;
      return store.open(account, mailbox);
    },
  });
  const finished = session.snapshot();
  // S2 is still in the live buffer while S1 waits on the store, so a live reading would show it.
  const queued = session.receive(latin1("S1 SELECT INBOX\r\nS2 NOOP\r\n"));
  await entered.promise;
  expect(session.snapshot()).toEqual(finished);
  open.resolve();
  await queued;
  expect(session.snapshot().phase.name).toBe("selected");
});
