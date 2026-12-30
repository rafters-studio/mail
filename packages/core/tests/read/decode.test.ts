// Decoding a part's text and a header's encoded words (RFC 2045 6, RFC 2047).
import { expect, test } from "vite-plus/test";
import { binary, decodeWords, readMessage, section, transferDecode } from "../../src/read/index.ts";
import { bytes } from "../fixtures/read.ts";

test("a base64 part decodes to its bytes", () => {
  const message = bytes("attachment");
  const pdf = section(readMessage(message).root, "2");
  const body = binary(message).slice(pdf?.body.start, pdf?.body.end);
  // The attachment case's 3,000 bytes: byte i is i mod 256.
  expect(transferDecode(body, "base64")).toEqual(
    Uint8Array.from({ length: 3000 }, (_, i) => i % 256),
  );
});

test("encoded words decode, join, and leave what does not decode", () => {
  expect(decodeWords(readMessage(bytes("r7-decode")).subject ?? "")).toBe(
    "café ok \u2714 =?nosuch?Q?x?=",
  );
});
