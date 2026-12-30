// readMessage's own rules: every fixture against its golden, and the bound on parts that
// keeps a hostile message from running a reader out of memory.
import { describe, expect, test } from "vite-plus/test";
import { readMessage, type Part, type Read } from "../../src/read/index.ts";
import { encode, everyFixture } from "../fixtures/read.ts";

const codes = (r: Read, code: string) => r.problems.filter((p) => p.code === code);

/** How many parts a tree holds, its root among them. */
function count(p: Part): number {
  return (
    1 + (p.message === null ? 0 : count(p.message)) + p.children.reduce((n, c) => n + count(c), 0)
  );
}

test("every reading fixture reads exactly as its golden", () => {
  everyFixture();
});

describe("at most 10,000 parts are read", () => {
  const top = "From: a@x.test\r\nContent-Type: multipart/mixed; boundary=t\r\n\r\n";
  const leaf = "--t\r\n\r\nleaf\r\n";
  const inner = "--t\r\nContent-Type: multipart/mixed; boundary=i\r\n\r\n--i\r\n\r\nx\r\n--i--\r\n";
  const message = "--t\r\nContent-Type: message/rfc822\r\n\r\nFrom: a@x.test\r\n\r\nx\r\n";

  test.each([
    ["flat and closed", leaf, "--t--\r\n"],
    ["flat and never closed", leaf, ""],
    ["nested", inner, "--t--\r\n"],
    ["nested and never closed", inner, ""],
    ["message parts", message, "--t--\r\n"],
  ])("%s: the rest is left unread inside its parent", (_shape, each, end) => {
    const text = `${top}${each.repeat(10_100)}${end}`;
    const r = readMessage(encode(text));
    expect(count(r.root)).toBeLessThanOrEqual(10_000);
    expect(count(r.root)).toBeGreaterThan(9_990);
    expect(codes(r, "too-many-parts")).toEqual([
      { code: "too-many-parts", field: "content-type", detail: "parts over 10000" },
    ]);
    expect(codes(r, "multipart-unclosed")).toEqual([]);
    expect(r.root.body.end).toBe(text.length);
    // The last part read ends where the next begins.
    const last = r.root.children.at(-1);
    expect(text.slice(last?.body.end, (last?.body.end ?? 0) + 5)).toBe("\r\n--t");
  });
});
