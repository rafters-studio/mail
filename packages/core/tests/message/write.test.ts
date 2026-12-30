// The writer's rules (RFC 5322 2.1.1, 3.6; RFC 2045 6.7; form 01a18fda) that no scenario shows:
// its exact bytes, its line rules, its refusals and its envelope.
import { describe, expect, test } from "vite-plus/test";
import {
  box,
  CASE_NAMES,
  expectRefused,
  expectWithin78,
  header,
  testMail,
  text,
  writeCase,
} from "../cases.ts";
import { mary, sean } from "../fixtures/people.ts";

const doc = [{ p: ["Hello."] }];

describe("the bytes written", () => {
  test.each(CASE_NAMES)(
    "the %s case is its golden, in lines of at most 78, CRLF and 7-bit",
    (name) => {
      expectWithin78(text(writeCase(name)));
    },
  );

  test("a Reply-To is written", () => {
    const written = testMail().compose({
      from: box("noreply", "rafters.studio"),
      replyTo: [box("support", "rafters.studio")],
    })({ doc });
    expect(header(written, "Reply-To")).toBe("support@rafters.studio");
  });
});

describe("what the writer refuses, drawing no entropy", () => {
  const to = [mary];

  test.each([
    [
      "a line break in an address",
      { from: sean, to, replyTo: [box("a\r\nBcc: b", "x.example")] },
      { doc },
      "address",
      "replyTo[0].addr.local",
      "addresses must be US-ASCII dot-atom text",
    ],
    [
      "a line break in a subject",
      { from: sean, to, subject: "Hi\r\nBcc: b@x.example" },
      { doc },
      "invalid",
      "subject",
      "does not match its schema",
    ],
    [
      "a link to anything but http, https or mailto",
      { from: sean, to },
      { doc: [{ p: [{ a: "click here", href: "javascript:alert(1)" }] }] },
      "unsafe-link",
      "doc[0].p[0].href",
      "links must be http, https or mailto",
    ],
  ] as const)("%s", (_rule, head, content, code, field, said) => {
    // @ts-expect-error -- two of these heads are not heads, which is what the writer refuses
    expectRefused((mail) => mail.compose(head)(content), code, field, said);
  });
});

describe("the envelope", () => {
  test("recipients are To, then Cc, then Bcc, each once, compared as addresses compare", () => {
    const written = testMail().compose({
      from: sean,
      to: [box("mary", "example.com")],
      cc: [box("john", "example.org"), box("mary", "EXAMPLE.COM"), box("Mary", "example.com")],
      bcc: [box("john", "example.org")],
    })({ doc });
    expect(written.envelope.to).toEqual([
      "mary@example.com",
      "john@example.org",
      "Mary@example.com",
    ]);
  });
});
