// The session's own rules that no golden shows: how a failing store ends it, and how much it buffers.
import { expect, test } from "vite-plus/test";
import { CAPABILITIES, createImapSession, type ImapStore } from "../../src/imap/index.ts";
import { binary } from "../../src/read/index.ts";
import { latin1 } from "./record.ts";
import { memoryStore } from "./store.ts";

const LOGIN = 'L1 LOGIN sean@rafters.studio "pa ss\\"word"\r\n';

test("a store call that rejects rejects that session call and every later one", async () => {
  const down = new Error("the store is down");
  const session = createImapSession({
    store: { ...memoryStore(), open: () => Promise.reject(down) },
  });
  expect(binary(await session.receive(latin1(LOGIN)))).toBe(
    `L1 OK [CAPABILITY ${CAPABILITIES}] LOGIN completed\r\n`,
  );
  await expect(session.receive(latin1("L2 SELECT INBOX\r\n"))).rejects.toBe(down);
  await expect(session.receive(latin1("L3 NOOP\r\n"))).rejects.toBe(down);
});

test("whole pipelined commands are answered however many arrive in one call", async () => {
  const session = createImapSession({ store: memoryStore() });
  const answer = binary(await session.receive(latin1("N NOOP\r\n".repeat(200_000))));
  expect(answer).toBe("N OK NOOP completed\r\n".repeat(200_000));
  expect(session.closed()).toBe(false);
});

test("one command buffered past MAX_LITERAL plus MAX_LINE gets the BYE and leaves no buffer", async () => {
  const literal = `{${1 << 19}+}\r\n${"x".repeat(1 << 19)} `;
  const session = createImapSession({ store: memoryStore() });
  const bye = binary(await session.receive(latin1(`M LIST ${literal.repeat(3)}`)));
  expect(bye).toBe("* BYE command too long\r\n");
  expect(session.closed()).toBe(true);
  expect(session.snapshot().buffer).toBe("");
});

test("a FETCH is refused only when it names messages and every one of them is gone", async () => {
  const store = memoryStore();
  const session = createImapSession({
    store: {
      ...store,
      bytes: async (account, mailbox, uid) =>
        uid === 1 ? null : store.bytes(account, mailbox, uid),
    },
  });
  await session.receive(latin1(`${LOGIN}S SELECT INBOX\r\n`));
  const say = async (line: string) => binary(await session.receive(latin1(`${line}\r\n`)));
  expect(await say("a FETCH 1 (BODY.PEEK[])")).toBe("a NO requested messages no longer exist\r\n");
  expect(await say("b FETCH 1:2 (BODY.PEEK[TEXT])")).toMatch(
    /^\* 2 FETCH [\s\S]*b OK FETCH completed\r\n$/,
  );
  expect(await say("c UID FETCH 99 (BODY.PEEK[])")).toBe("c OK UID FETCH completed\r\n");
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

/** A flag change by a client the session has not heard of. */
const elsewhere = (store: ImapStore, change: "add" | "replace", ...flags: string[]) =>
  store.setFlags("acct-sean", "INBOX", 1, change, flags);

test("+FLAGS and -FLAGS change what the mailbox holds, and FLAGS replaces it", async () => {
  const store = memoryStore();
  const say = await selected(store);
  await elsewhere(store, "add", "$Other", "\\Flagged");
  expect(await say("a STORE 1 +FLAGS (\\answered $other)")).toBe(
    "* 1 FETCH (FLAGS ($Other \\Flagged \\Answered))\r\na OK STORE completed\r\n",
  );
  await elsewhere(store, "add", "\\Draft");
  expect(await say("b STORE 1 -FLAGS ($OTHER)")).toBe(
    "* 1 FETCH (FLAGS (\\Flagged \\Answered \\Draft))\r\nb OK STORE completed\r\n",
  );
  await elsewhere(store, "add", "$Late");
  expect(await say("c STORE 1 FLAGS (\\Deleted)")).toBe(
    "* 1 FETCH (FLAGS (\\Deleted))\r\nc OK STORE completed\r\n",
  );
});

test.each([
  ["+FLAGS.SILENT (\\Answered)", "\\Flagged \\Answered"],
  ["-FLAGS.SILENT (\\Seen)", "\\Flagged"],
])("%s sends nothing, and the next sync tells the other client's change", async (item, after) => {
  const store = memoryStore();
  const say = await selected(store);
  await elsewhere(store, "add", "\\Flagged");
  expect(await say(`a STORE 1 ${item}`)).toBe("a OK STORE completed\r\n");
  expect(await say.sync()).toBe(`* 1 FETCH (FLAGS (${after}))\r\nn OK NOOP completed\r\n`);
});

test("FLAGS.SILENT replaces the list, and leaves the next sync nothing to tell", async () => {
  const store = memoryStore();
  const say = await selected(store);
  await elsewhere(store, "add", "\\Flagged");
  expect(await say("a STORE 1 FLAGS.SILENT (\\Draft)")).toBe("a OK STORE completed\r\n");
  expect(await say.sync()).toBe("n OK NOOP completed\r\n");
  expect(await say("c FETCH 1 (FLAGS)")).toBe(
    "* 1 FETCH (FLAGS (\\Draft))\r\nc OK FETCH completed\r\n",
  );
});

test("reading adds \\Seen though the session still shows it, and reports only a change", async () => {
  const store = memoryStore();
  const say = await selected(store);
  const read = "FETCH 1 (BODY[HEADER.FIELDS (X-NONE)])";
  const answer = "BODY[HEADER.FIELDS (X-NONE)] {2}\r\n\r\n)";
  expect(await say(`a ${read}`)).toContain("* 1 FETCH (FLAGS (\\Seen) BODY");
  expect(await say(`b ${read}`)).toBe(`* 1 FETCH (${answer}\r\nb OK FETCH completed\r\n`);
  await elsewhere(store, "replace");
  expect(await say(`c ${read}`)).toBe(`* 1 FETCH (${answer}\r\nc OK FETCH completed\r\n`);
  expect((await store.held("acct-sean", "INBOX", [1]))[0]?.flags).toEqual(["\\Seen"]);
});
