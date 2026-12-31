// The session's own rules that no golden shows: how a failing store ends it, what an expunge drops, and
// what a silent change leaves to tell.
import { expect, test } from "vite-plus/test";
import { CAPABILITIES, createImapSession, type ImapStore } from "../../src/imap/index.ts";
import { binary } from "../../src/read/index.ts";
import { latin1 } from "./record.ts";
import { memoryStore } from "./store.ts";

const LOGIN = 'L1 LOGIN sean@rafters.studio "pa ss\\"word"\r\n';

test("a store call that rejects rejects that session call and every later one", async () => {
  const down = new Error("the store is down");
  const locked = createImapSession({
    store: { ...memoryStore(), login: () => Promise.reject(down) },
  });
  await expect(locked.receive(latin1(LOGIN))).rejects.toBe(down);
  const session = createImapSession({
    store: { ...memoryStore(), open: () => Promise.reject(down) },
  });
  expect(binary(await session.receive(latin1(LOGIN)))).toBe(
    `L1 OK [CAPABILITY ${CAPABILITIES}] LOGIN completed\r\n`,
  );
  await expect(session.receive(latin1("L2 SELECT INBOX\r\n"))).rejects.toBe(down);
  await expect(session.receive(latin1("L3 NOOP\r\n"))).rejects.toBe(down);
  // Read as nothing there, a mailbox that fails at a sync would have the app drop every message.
  const store = memoryStore();
  const say = await selected(store);
  store.open = () => Promise.reject(down);
  await expect(say.sync()).rejects.toBe(down);
});

test("EXPUNGE and UID EXPUNGE announce and drop only what the store says it removed", async () => {
  const store = memoryStore();
  const session = createImapSession({
    store: {
      ...store,
      // Another app has just taken the mark off UID 1, so the store keeps it.
      expunge: (account, mailbox, uids) =>
        store.expunge(
          account,
          mailbox,
          uids.filter((uid) => uid !== 1),
        ),
    },
  });
  await session.receive(latin1(`${LOGIN}S SELECT INBOX\r\n`));
  const say = async (line: string) => binary(await session.receive(latin1(`${line}\r\n`)));
  await say("a STORE 1:3 +FLAGS.SILENT (\\Deleted)");
  expect(await say("b UID EXPUNGE 1:2")).toBe("* 2 EXPUNGE\r\nb OK UID EXPUNGE completed\r\n");
  expect(await say("c EXPUNGE")).toBe("* 2 EXPUNGE\r\nc OK EXPUNGE completed\r\n");
  expect(await say("d FETCH 1:2 (UID)")).toBe(
    "* 1 FETCH (UID 1)\r\n* 2 FETCH (UID 4)\r\nd OK FETCH completed\r\n",
  );
});

/** A session with INBOX selected over `store`, and one command's answer as text. */
async function selected(store: ImapStore) {
  const session = createImapSession({ store });
  await session.receive(latin1(`${LOGIN}S SELECT INBOX\r\n`));
  const say = async (line: string) => binary(await session.receive(latin1(`${line}\r\n`)));
  // The host's word that the mailbox changed, then the command that may report it.
  return Object.assign(say, {
    sync: async () => {
      await session.changed();
      return say("n NOOP");
    },
  });
}

test.each([
  ["+FLAGS.SILENT (\\Answered)", "\\Flagged \\Answered"],
  ["-FLAGS.SILENT (\\Seen)", "\\Flagged"],
])("%s sends nothing, and the next sync tells the other client's change", async (item, after) => {
  const store = memoryStore();
  const say = await selected(store);
  // Another client, which the session has not heard of.
  await store.setFlags("acct-sean", "INBOX", 1, "add", ["\\Flagged"]);
  expect(await say(`a STORE 1 ${item}`)).toBe("a OK STORE completed\r\n");
  expect(await say.sync()).toBe(`* 1 FETCH (FLAGS (${after}))\r\nn OK NOOP completed\r\n`);
});
