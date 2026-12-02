// FETCH's own rules (FR-MAIL-047, FR-MAIL-048): a body leaves as a view on the stored bytes, a message
// is parsed only when an item needs the parse, and a string goes quoted or as a literal.
import { expect, test, vi } from "vite-plus/test";
import { fetchItems, load } from "../../src/imap/fetch.ts";
import { createImapSession, type ImapStore } from "../../src/imap/index.ts";
import { binary, readMessage } from "../../src/read/index.ts";
import { latin1 } from "./record.ts";

// The second test watches the reader; every call still does what it does.
vi.mock("../../src/read/index.ts", async (original) => {
  const read = await original<typeof import("../../src/read/index.ts")>();
  return { ...read, binary: vi.fn(read.binary), readMessage: vi.fn(read.readMessage) };
});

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
  setFlags: async () => {},
  expunge: async () => {},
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

test("a body, a part and a partial each leave as one view on the stored bytes", () => {
  const stored = latin1(TWO_PARTS);
  const part = TWO_PARTS.indexOf("plain");
  const asked: [string, number, number][] = [
    ["BODY[]", 0, stored.length],
    ["BODY.PEEK[]", 0, stored.length],
    ["RFC822", 0, stored.length],
    ["BODY.PEEK[1]", part, part + 5],
    ["BODY.PEEK[]<4.9>", 4, 13],
    ["BODY.PEEK[1]<1.3>", part + 1, part + 4],
  ];
  const held = { uid: 1, flags: [], internalDate: new Date(0), size: stored.length };
  for (const [item, start, end] of asked) {
    const [one] = fetchItems({ kind: "atom", text: item }) ?? [];
    const pieces = one?.render({ held, message: load(stored) }) ?? [];
    const views = pieces.filter((p) => p instanceof Uint8Array);
    expect(
      views.map((v) => [v.buffer, v.byteOffset, v.length]),
      item,
    ).toEqual([[stored.buffer, start, end - start]]);
    // Only the words around the literal are text, so no string holds the body.
    expect(pieces.filter((p) => typeof p === "string").join("").length, item).toBeLessThan(40);
  }
});

test("a FETCH of BODY.PEEK[] alone does not parse the message, and a part parses it once", async () => {
  const stored = latin1(TWO_PARTS);
  const session = await examining(stored);
  vi.mocked(readMessage).mockClear();
  vi.mocked(binary).mockClear();
  const response = await session.receive(latin1("A3 FETCH 1 BODY.PEEK[]\r\n"));
  expect(response.length).toBeGreaterThan(stored.length);
  expect(vi.mocked(readMessage).mock.calls).toEqual([]);
  expect(vi.mocked(binary).mock.calls.some(([b]) => b.buffer === stored.buffer)).toBe(false);
  await session.receive(latin1("A4 FETCH 1 BODY.PEEK[1]\r\n"));
  expect(vi.mocked(readMessage).mock.calls.map(([b]) => b.buffer)).toEqual([stored.buffer]);
});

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

test("BODYSTRUCTURE counts a large part's octets and lines without decoding its body", async () => {
  // A text part, then a text attachment of 1 MiB, so its boundary and its lines are found too.
  const line = `${"x".repeat(76)}\r\n`;
  const count = Math.ceil((1024 * 1024) / line.length);
  const head = "From: a@x.test\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n";
  const stored = latin1(
    `${head}--b\r\n\r\nplain\r\n--b\r\nContent-Type: text/csv\r\n\r\n${line.repeat(count)}--b--\r\n`,
  );
  const decoded = vi.spyOn(String, "fromCharCode");
  const response = await answer(stored, "BODYSTRUCTURE");
  const octets = decoded.mock.calls.reduce((all, call) => all + call.length, 0);
  decoded.mockRestore();
  // The last line's CRLF belongs to the delimiter (RFC 2046 5.1.1).
  expect(response).toContain(
    `(("text" "plain" NIL NIL NIL "7bit" 5 1 NIL NIL NIL NIL)("text" "csv" NIL NIL NIL "7bit" ${count * line.length - 2} ${count} `,
  );
  // The session's commands and the message's header sections are all that was decoded.
  expect(octets).toBeLessThan(1024);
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
