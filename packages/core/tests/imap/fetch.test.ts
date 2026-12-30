// FETCH's own rules (FR-MAIL-047, FR-MAIL-048): a string goes quoted or as a literal, and a part's bounds
// are found on the bytes.
import { expect, test } from "vite-plus/test";
import { createImapSession, type ImapStore } from "../../src/imap/index.ts";
import { binary, readMessage } from "../../src/read/index.ts";
import { latin1 } from "./record.ts";

// A message of two parts: text, then 8-bit octets.
const TWO_PARTS = [
  "From: a@x.test\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n",
  "--b\r\n\r\nplain\r\n--b\r\n\r\ncaf\xe9\r\n--b--\r\n",
].join("");
const DONE = "A3 OK FETCH completed\r\n";

/** A store holding one message, handing out the same array every time. */
const holding = (stored: Uint8Array): ImapStore => ({
  login: async () => "a",
  mailboxes: async () => ["INBOX"],
  open: async () => ({
    uidValidity: 1,
    uidNext: 2,
    messages: [{ uid: 1, flags: [], internalDate: new Date(0), size: stored.length }],
  }),
  held: async () => [],
  bytes: async () => stored,
  setFlags: async () => [],
  expunge: async () => [],
});

/** A session past LOGIN and EXAMINE over a store holding `stored`. */
async function examining(stored: Uint8Array) {
  const session = createImapSession({ store: holding(stored) });
  await session.receive(latin1("A1 LOGIN u p\r\nA2 EXAMINE INBOX\r\n"));
  return session;
}

/** What the session answers to `FETCH 1 <item>` over a store holding `stored`, as binary text. */
async function answer(stored: Uint8Array, item: string): Promise<string> {
  const session = await examining(stored);
  return binary(await session.receive(latin1(`A3 FETCH 1 ${item}\r\n`)));
}

test("octets go quoted when they can and as a literal when they cannot", async () => {
  const stored = latin1(TWO_PARTS);
  const literal = (label: string, value: string): string =>
    `* 1 FETCH (${label} {${value.length}}\r\n${value})\r\n${DONE}`;
  expect(await answer(stored, "BODY.PEEK[2]")).toBe(literal("BODY[2]", "caf\xe9"));
  expect(await answer(stored, "BODY.PEEK[1]")).toBe(`* 1 FETCH (BODY[1] "plain")\r\n${DONE}`);
  expect(await answer(stored, "BODY.PEEK[]<0.5>")).toBe(`* 1 FETCH (BODY[]<0> "From:")\r\n${DONE}`);
  // What is built, not cut from the bytes, is a literal under the same rule.
  expect(await answer(latin1('Subject: "hi"\r\n\r\nbody'), "ENVELOPE")).toContain('{4}\r\n"hi"');
  for (const special of ["\r", "\n", "\0", '"', "\\", "\x80", "\xff"]) {
    expect(await answer(latin1(`From: a\r\n\r\n${special}`), "BODY.PEEK[TEXT]"), special).toBe(
      literal("BODY[TEXT]", special),
    );
  }
});

test("a part's bounds are found on the bytes: lookalike delimiters stay in the body, and a header ends at any line break", () => {
  // Lines like a delimiter are not one: a longer boundary, one dash, and `--` with more after it.
  const lookalikes = "one\r\n--bc\r\n--b-x\r\n--b--x";
  const bounded = latin1(
    `Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n\r\n${lookalikes}\r\n--b \t\r\n\r\ntwo\r\n--b--\r\n`,
  );
  const bodies = readMessage(bounded).root.children.map((p) =>
    binary(bounded.subarray(p.body.start, p.body.end)),
  );
  expect(bodies).toEqual([lookalikes, "two"]);
  // A CR alone ends the header too, and a message that opens with a line break has none.
  expect(readMessage(latin1("Subject: s\r\rbody")).subject).toBe("s");
  expect(readMessage(latin1("\r\nSubject: s\r\n\r\nbody")).fields).toEqual([]);
});
