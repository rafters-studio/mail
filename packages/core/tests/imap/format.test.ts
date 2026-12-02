// Writing a response as octets (RFC 3501 2.2).
import { expect, test } from "vite-plus/test";
import { bytes } from "../../src/imap/format.ts";
import { binary } from "../../src/read/index.ts";

test("a binary text of every byte value becomes the same octets", () => {
  const source = new Uint8Array(1024 * 1024).map((_, i) => i % 256);
  expect(Buffer.compare(source, bytes(binary(source)))).toBe(0);
});
