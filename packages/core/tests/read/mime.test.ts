// What a caller asks of a part (RFC 2045 5.1, RFC 9051 6.4.5, 7.5.2).
import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { bodyLines, contentType, partFields, readMessage, section } from "../../src/read/index.ts";
import { FIXTURES } from "../fixtures/read.ts";

const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`${name}.eml`, FIXTURES)));
const attachment = bytes("attachment");
const allHeader = bytes("r9-all-header");
const { root } = readMessage(attachment);

test("a Content-Type value gives its type and parameters", () => {
  expect(contentType('text/plain; charset="utf-8"; format=flowed')).toEqual({
    type: "text/plain",
    params: { charset: "utf-8", format: "flowed" },
  });
});

test("a section that does not exist is null", () => {
  expect(section(root, "9")).toBeNull();
  expect(section(root, "2.1.1")).toBeNull();
});

test('section "1" of a message with no parts is its root', () => {
  const alone = readMessage(allHeader).root;
  expect(section(alone, "1")).toBe(alone);
});

test("a part's own header fields are read in order", () => {
  const pdf = section(root, "2");
  expect(pdf && partFields(attachment, pdf).map((f) => f.name)).toEqual([
    "Content-Type",
    "Content-Transfer-Encoding",
    "Content-Disposition",
  ]);
});

test("a part's body lines are counted as IMAP counts them", () => {
  const lines = ["1.1", "2"].map((path) => {
    const part = section(root, path);
    return part && bodyLines(attachment, part);
  });
  expect(lines).toEqual([1, 53]);
  expect(bodyLines(allHeader, readMessage(allHeader).root)).toBe(0);
});
