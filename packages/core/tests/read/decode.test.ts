// Decoding a part's text and a header's encoded words (RFC 2045 6, RFC 2047).
import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import {
  binary,
  decodeWords,
  partText,
  readMessage,
  section,
  transferDecode,
} from "../../src/read/index.ts";
import { FIXTURES } from "../fixtures/read.ts";

const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`${name}.eml`, FIXTURES)));

test("a base64 part decodes to its bytes", () => {
  const message = bytes("attachment");
  const pdf = section(readMessage(message).root, "2");
  const body = binary(message).slice(pdf?.body.start, pdf?.body.end);
  // The attachment case's 3,000 bytes: byte i is i mod 256.
  expect(transferDecode(body, "base64")).toEqual(
    Uint8Array.from({ length: 3000 }, (_, i) => i % 256),
  );
});

test('quoted-printable drops white space at the end of a line, so "=" and spaces is a soft break', () => {
  expect(transferDecode("a  \r\nb=  \r\nc\t", " Quoted-Printable ")).toEqual(
    new TextEncoder().encode("a\r\nbc"),
  );
});

test('quoted-printable keeps an "=" that is no escape, and an unknown charset decodes as UTF-8', () => {
  const message = bytes("r7-decode");
  expect(partText(binary(message), readMessage(message).root)).toBe("a=b =zz café\r\n");
});

test("encoded words decode, join, and leave what does not decode", () => {
  expect(decodeWords(readMessage(bytes("r7-decode")).subject ?? "")).toBe(
    "café ok ✔ =?nosuch?Q?x?=",
  );
});

test("a folded subject in another script decodes to the subject written", () => {
  // U+2615 is written as an escape: the repo keeps emoji out of its source.
  expect(decodeWords(readMessage(bytes("intl")).subject ?? "")).toBe(
    "Café ☕ meeting — 日本語の件名が長いので折り返しが必要です and a little more English to force folding",
  );
});
