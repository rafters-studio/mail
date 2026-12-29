// readMessage's own rules: every fixture against its golden, and the two bounds that keep a
// hostile message from running a reader out of memory.
import { describe, expect, test } from "vite-plus/test";
import { readMessage, type Part, type Read } from "../../src/read/index.ts";
import { encode, everyFixture } from "../fixtures/read.ts";

const MIB = 1024 * 1024;
const codes = (r: Read, code: string) => r.problems.filter((p) => p.code === code);

/** The header of a message from a@x.test, then the fields of `fill`, up to `size` bytes in all. */
function header(fill: string, size: number): string {
  const start = "From: a@x.test\r\nMessage-ID: <early@x.test>\r\n";
  return start + fill.repeat(Math.ceil((size - start.length) / fill.length));
}

/** How many parts a tree holds, its root among them. */
function count(p: Part): number {
  return (
    1 + (p.message === null ? 0 : count(p.message)) + p.children.reduce((n, c) => n + count(c), 0)
  );
}

test("every reading fixture reads exactly as its golden", () => {
  everyFixture();
});

describe("a header section is read to 1 MiB", () => {
  test("a field before the bound reads and one after it does not", () => {
    const over = readMessage(encode(`${header("X: y\r\n", MIB)}Late: z\r\n\r\nbody\r\n`));
    expect(over.messageId).toBe("early@x.test");
    expect(over.fields.map((f) => f.name)).not.toContain("Late");
    expect(codes(over, "header-too-large")).toHaveLength(1);
  });

  test("a bound inside a line break reads as neither half of one", () => {
    const inside = readMessage(encode(`X:y\r\n${"X: y\r\n".repeat(MIB / 6 + 1)}\r\nbody\r\n`));
    expect(codes(inside, "header-too-large")).toHaveLength(1);
    expect(codes(inside, "bare-line-break")).toEqual([]);
  });

  test("one line past the bound reads to the bound", () => {
    const line = readMessage(encode(`X: ${"y".repeat(MIB)}`));
    expect(line.fields[0]?.value).toHaveLength(MIB - 3);
    expect(codes(line, "header-too-large")).toHaveLength(1);
  });

  test("a part's header section is bounded too", () => {
    const nested = readMessage(
      encode(
        `From: a@x.test\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n${header("X: y\r\n", MIB)}Late: z\r\n\r\nbody\r\n--b--\r\n`,
      ),
    );
    expect(codes(nested, "header-too-large")).toHaveLength(1);
  });

  test("a section exactly at the bound is read whole", () => {
    const whole = "X: yyyy\r\n".repeat(MIB / 9);
    const at = readMessage(encode(`${whole}${"x".repeat(MIB - whole.length - 3)}: y\r\n\r\nbody`));
    expect(codes(at, "header-too-large")).toEqual([]);
    expect(at.fields.at(-1)?.value).toBe("y");
  });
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

  test("the root and 9,999 parts are the bound and not past it", () => {
    const fits = readMessage(encode(`${top}${leaf.repeat(9_999)}--t--\r\n`));
    expect(count(fits.root)).toBe(10_000);
    expect(fits.problems.filter((p) => p.code !== "missing-required")).toEqual([]);
    // So too when unclosed: the end was reached, and nothing else says so.
    const unclosed = readMessage(encode(`${top}${leaf.repeat(9_999)}`));
    expect(codes(unclosed, "multipart-unclosed")).toEqual([
      { code: "multipart-unclosed", field: "content-type", detail: "t" },
    ]);
  });
});
