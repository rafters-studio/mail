// What mail may change in a message (RFC 6409 8, form 01a19de8): the rules of each function that reads
// or rewrites the raw text.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vite-plus/test";
import { binary, readMessage } from "../../src/read/index.ts";
import { asSent, hasBadBytes, holdInput, originators } from "../../src/submit/message.ts";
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

  test("a Sender must be the person's own too", () => {
    expect(of(`${FROM}Sender: boss@rafters.studio\r\n`)).toEqual({
      from: "sean@rafters.studio",
      all: ["sean@rafters.studio", "boss@rafters.studio"],
    });
  });
});

describe("asSent", () => {
  const before = `${FROM}X-Bcc: stays@example.org\r\n Folded: stays\r\n`;
  const after = `${DATE}${ID}\r\nBcc: this body line stays\r\n`;

  test.each([
    ["in capitals", "BCC: hidden@example.org\r\n"],
    ["with a tab before the colon", "Bcc\t: hidden@example.org\r\n"],
    ["folded", "Bcc: hidden@example.org,\r\n other@example.org,\r\n\tthird@example.org\r\n"],
    ["resent", "Resent-Bcc: hidden@example.org\r\n"],
  ])("a blind field %s goes whole, and every other byte stays", (_name, field) => {
    expect(sent(`${before}${field}${after}`).text).toBe(`${before}${after}`);
    expect(sent(`${field}${before}${after}`).text).toBe(`${before}${after}`);
    // A missing Date and Message-ID are written above what is left, and all of that goes.
    const added = "Date: Mon, 2 Mar 2026 17:00:00 +0000\r\nMessage-ID: <abc@rafters.studio>\r\n";
    expect(sent(`${FROM}${field}\r\nBody\r\n`).text).toBe(`${added}${FROM}\r\nBody\r\n`);
  });

  test("a blind field ending a message that is all header goes too", () => {
    expect(sent(`${FROM}${DATE}${ID}Bcc: hidden@example.org\r\n`).text).toBe(`${FROM}${DATE}${ID}`);
  });
});

describe("hasDate and holdInput", () => {
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const bytes = latin1(`${FROM}\r\nBody\r\n`);

  test("an edit, another mailbox and another day each hash apart, and the same input together", () => {
    const one = hash(holdInput("box", bytes, ""));
    expect(hash(holdInput("box", bytes, ""))).toBe(one);
    expect(hash(holdInput("box", latin1(`${FROM}\r\nEdit\r\n`), ""))).not.toBe(one);
    expect(hash(holdInput("fox", bytes, ""))).not.toBe(one);
    expect(hash(holdInput("box", bytes, "2026-03-03"))).not.toBe(one);
  });
});
