// What mail may change in a message (RFC 6409 8, form 01a19de8): the rules of each function that reads
// or rewrites the raw text.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vite-plus/test";
import { binary, readMessage } from "../../src/read/index.ts";
import {
  asSent,
  hasBadBytes,
  hasDate,
  headerEnd,
  holdInput,
  originators,
} from "../../src/submit/message.ts";
import { now } from "../env.ts";
import { latin1 } from "../imap/record.ts";

const FROM = "From: sean@rafters.studio\r\n";
const DATE = "Date: Mon, 2 Mar 2026 10:00:00 -0700\r\n";
const ID = "Message-ID: <kept@rafters.studio>\r\n";
const written = { hash: "abc", domain: "rafters.studio", at: now() };

/** The message as it would be sent, as binary text, and the id it carries. */
function sent(message: string): { text: string; messageId: string } {
  const { bytes, messageId } = asSent(message, readMessage(latin1(message)), written);
  return { text: binary(bytes), messageId };
}

describe("hasBadBytes", () => {
  test.each([
    ["a byte of 0x80 or above", "caf\xe9\r\n"],
    ["a NUL", "nul\0\r\n"],
    ["a bare LF", "a\nb\r\n"],
    ["a bare CR", "a\rb\r\n"],
    ["a line of 1,001 octets with its CRLF", `${"x".repeat(999)}\r\n`],
  ])("%s is bad", (_name, text) => {
    expect(hasBadBytes(text)).toBe(true);
  });

  test("a line of 1,000 octets with its CRLF is not", () => {
    expect(hasBadBytes(`${"x".repeat(998)}\r\n${"y".repeat(998)}\r\n`)).toBe(false);
  });
});

describe("originators", () => {
  const of = (header: string) => originators(readMessage(latin1(`${header}\r\nBody\r\n`)));

  test.each([
    ["two From fields", `${FROM}From: ceo@rafters.studio\r\n`],
    ["two From fields the other way", `From: ceo@rafters.studio\r\n${FROM}`],
    ["a From of two addresses", "From: sean@rafters.studio, alias@rafters.studio\r\n"],
    ["no From", DATE],
    ["a From that is a group", "From: staff: sean@rafters.studio;\r\n"],
    ["two Sender fields", `${FROM}Sender: sean@rafters.studio\r\nSender: alias@rafters.studio\r\n`],
    ["a Sender that cannot be read", `${FROM}Sender: not an address\r\n`],
  ])("%s names nobody", (_name, header) => {
    expect(of(header)).toBeNull();
  });

  test("one From is the sender as written, display name or not", () => {
    expect(of('From: "Sean S." <Sean@rafters.studio>\r\n')).toEqual({
      from: "Sean@rafters.studio",
      all: ["Sean@rafters.studio"],
    });
  });

  test("a Sender must be the person's own too", () => {
    expect(of(`${FROM}Sender: boss@rafters.studio\r\n`)).toEqual({
      from: "sean@rafters.studio",
      all: ["sean@rafters.studio", "boss@rafters.studio"],
    });
  });
});

describe("headerEnd", () => {
  test("the header ends at its empty line, or at the end of a message that is all header", () => {
    expect(headerEnd(`${FROM}\r\nBody\r\n`)).toBe(FROM.length);
    expect(headerEnd(FROM)).toBe(FROM.length);
    expect(headerEnd("\r\nBody\r\n")).toBe(0);
  });
});

describe("asSent", () => {
  const before = `${FROM}X-Bcc: stays@example.org\r\n Folded: stays\r\n`;
  const after = `${DATE}${ID}\r\nBcc: this body line stays\r\n`;

  test.each([
    ["in capitals", "BCC: hidden@example.org\r\n"],
    ["with a tab before the colon", "Bcc\t: hidden@example.org\r\n"],
    ["folded", "Bcc: hidden@example.org,\r\n\tother@example.org\r\n"],
    ["resent", "Resent-Bcc: hidden@example.org\r\n"],
  ])("a blind field %s goes whole, and every other byte stays", (_name, field) => {
    expect(sent(`${before}${field}${after}`).text).toBe(`${before}${after}`);
  });

  test("a blind field ending a message that is all header goes too", () => {
    expect(sent(`${FROM}${DATE}${ID}Bcc: hidden@example.org\r\n`).text).toBe(`${FROM}${DATE}${ID}`);
  });

  const rest = `${FROM}${DATE}\r\nBody\r\n`;
  test.each([
    ["none", ""],
    ["an empty one", "Message-ID:\r\n"],
    ["one of bad syntax", "Message-ID: not an id\r\n"],
    ["two", "Message-ID: <a@b.example>\r\nMessage-ID: <c@d.example>\r\n"],
    ["a folded one that does not close", "Message-ID:\r\n <folded@\r\n"],
  ])("with %s, one Message-ID is written from the hold's hash at From's domain", (_name, field) => {
    expect(sent(`${field}${rest}`)).toEqual({
      text: `Message-ID: <abc@rafters.studio>\r\n${rest}`,
      messageId: "abc@rafters.studio",
    });
  });

  test("one good Message-ID is kept, and so is a Date", () => {
    const message = `${ID}${rest}`;
    expect(sent(message)).toEqual({ text: message, messageId: "kept@rafters.studio" });
  });

  test("a missing Date is written from now, at +0000", () => {
    const message = `${FROM}${ID}\r\nBody\r\n`;
    const { text } = sent(message);
    expect(text).toBe(`Date: Mon, 2 Mar 2026 17:00:00 +0000\r\n${message}`);
    expect(readMessage(latin1(text)).date?.instant).toEqual(now());
  });
});

describe("hasDate and holdInput", () => {
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const bytes = latin1(`${FROM}\r\nBody\r\n`);

  test("a message has a Date only when it holds the field", () => {
    expect(hasDate(readMessage(latin1(`${FROM}${DATE}\r\n`)))).toBe(true);
    expect(hasDate(readMessage(bytes))).toBe(false);
  });

  test("the hold covers the mailbox, a NUL, the bytes and the day", () => {
    expect(binary(holdInput("box", bytes, "2026-03-02"))).toBe(
      `box\0${FROM}\r\nBody\r\n2026-03-02`,
    );
  });

  test("an edit, another mailbox and another day each hash apart, and the same input together", () => {
    const one = hash(holdInput("box", bytes, ""));
    expect(hash(holdInput("box", bytes, ""))).toBe(one);
    expect(hash(holdInput("box", latin1(`${FROM}\r\nEdited\r\n`), ""))).not.toBe(one);
    expect(hash(holdInput("other", bytes, ""))).not.toBe(one);
    expect(hash(holdInput("box", bytes, "2026-03-03"))).not.toBe(one);
  });
});
