// A command line and a message's end (RFC 5321 4.1.1, 2.3.8 and 4.5.2): the rules of the reader.
import { describe, expect, test } from "vite-plus/test";
import { binary } from "../../src/read/index.ts";
import { messageReader, readLine } from "../../src/submit/reader.ts";

const LONG = { kind: "bad", reply: "500 line too long" };
const ENDING = { kind: "bad", reply: "500 bad line ending" };

describe("readLine", () => {
  test("a whole line is its text and where the next begins", () => {
    expect(readLine("NOOP\r\nQUIT\r\n", false)).toEqual({ kind: "line", text: "NOOP", end: 6 });
  });

  test("a line not yet ended, or ended by a CR alone so far, needs more", () => {
    expect(readLine("NOO", false)).toEqual({ kind: "more" });
    expect(readLine("NOOP\r", false)).toEqual({ kind: "more" });
  });

  test("a bare LF or a bare CR closes", () => {
    expect(readLine("NOOP\nQUIT\r\n", false)).toEqual(ENDING);
    expect(readLine("NOOP\rQUIT\r\n", false)).toEqual(ENDING);
  });

  test("a command is 512 octets with its CRLF, a MAIL 1,012 and a continuation 12,288", () => {
    expect(readLine(`${"x".repeat(510)}\r\n`, false).kind).toBe("line");
    expect(readLine(`${"x".repeat(511)}\r\n`, false)).toEqual(LONG);
    expect(readLine(`MAIL ${"x".repeat(1005)}\r\n`, false).kind).toBe("line");
    expect(readLine(`mail ${"x".repeat(1006)}\r\n`, false)).toEqual(LONG);
    expect(readLine(`${"x".repeat(12_286)}\r\n`, true).kind).toBe("line");
    expect(readLine(`${"x".repeat(12_287)}\r\n`, true)).toEqual(LONG);
  });

  test("a line too long closes before its ending arrives, so one byte at a time closes where a whole line does", () => {
    expect(readLine("x".repeat(510), false)).toEqual({ kind: "more" });
    expect(readLine("x".repeat(511), false)).toEqual(LONG);
  });
});

describe("messageReader", () => {
  /** What a reader keeps of `text`, and where it says the message ended. */
  const read = (text: string, maxSize = 1000) => {
    const reader = messageReader(maxSize);
    const end = reader.read(text);
    return { end, kept: binary(reader.bytes()), size: reader.size() };
  };

  test("only CRLF, dot, CRLF ends a message, and what follows is left unread", () => {
    expect(read("a\r\n.\r\nNOOP\r\n")).toEqual({ end: 6, kept: "a\r\n", size: 3 });
    expect(read(".\r\n")).toEqual({ end: 3, kept: "", size: 0 });
  });

  test.each(["\n.\n", "\n.\r\n", "\r\n.\n", "\r.\r", "\r.\r\n", "\r\n.\rx"])(
    "%j does not end a message, so what follows it is still the message",
    (smuggled) => {
      const { end, kept } = read(`hello${smuggled}MAIL FROM:<x@y.z>\r\n`);
      expect(end).toBeNull();
      expect(kept).toContain("MAIL FROM:<x@y.z>\r\n");
    },
  );

  test("the leading period of any other line is undone", () => {
    expect(read("..two\r\n.lead\r\n.\r\n").kept).toBe(".two\r\nlead\r\n");
  });

  test("a message may arrive in any pieces", () => {
    const reader = messageReader(1000);
    const ends = [..."a\r\n..b\r\n.\r\n"].map((byte) => reader.read(byte));
    expect(ends.at(-1)).toBe(1);
    expect(ends.slice(0, -1).every((end) => end === null)).toBe(true);
    expect(binary(reader.bytes())).toBe("a\r\n.b\r\n");
  });

  test("past maxSize the bytes are counted and not kept, and the message is still read to its end", () => {
    expect(read("abcdef\r\n.\r\n", 4)).toEqual({ end: 11, kept: "abcd", size: 8 });
  });

  test("the store grows past its first 65,536 octets, up to maxSize", () => {
    const line = `${"x".repeat(98)}\r\n`;
    const text = line.repeat(1000);
    expect(read(`${text}.\r\n`, 200_000)).toEqual({ end: 100_003, kept: text, size: 100_000 });
    expect(read(`${text}.\r\n`, 70_000).kept).toBe(text.slice(0, 70_000));
  });
});
