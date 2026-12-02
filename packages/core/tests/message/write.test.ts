// The writer's rules (RFC 5322 2.1.1, 3.6; RFC 2045 6.7; form 01a18fda) that no scenario shows:
// its exact bytes, its line rules, its refusals and its envelope.
import { describe, expect, test } from "vite-plus/test";
import {
  CASE_NAMES,
  expectRefused,
  expectWithin78,
  header,
  testMail,
  text,
  writeCase,
} from "../cases.ts";
import { john, mary, sean } from "../fixtures/people.ts";

const doc = [{ p: ["Hello."] }];
const lines = (message: string) => message.split("\r\n");
const box = (local: string, domain: string) => ({ addr: { local, domain } });

describe("the bytes written", () => {
  test.each(CASE_NAMES)(
    "the %s case is its golden, in lines of at most 78, CRLF and 7-bit",
    (name) => {
      expectWithin78(text(writeCase(name)));
    },
  );

  test("the Date carries the author's local time and offset", () => {
    // The plain case is written at 2026-03-02 17:00:00 UTC by an author 420 minutes behind.
    expect(header(writeCase("plain"), "Date")).toBe("Mon, 2 Mar 2026 10:00:00 -0700");
  });

  test('a text line ending in a space ends in "=20"', () => {
    expect(lines(text(writeCase("rich")))).toContain(
      "Three things, briefly, and one important:=20",
    );
  });

  test("a long attachment type is on a line of its own", () => {
    expect(text(writeCase("docx"))).toContain(
      "\r\nContent-Type:\r\n application/vnd.openxmlformats-officedocument.wordprocessingml.document;\r\n",
    );
  });

  test("a Reply-To is written", () => {
    const written = testMail().compose({
      from: box("noreply", "rafters.studio"),
      replyTo: [box("support", "rafters.studio")],
    })({ doc });
    expect(header(written, "Reply-To")).toBe("support@rafters.studio");
  });

  test("an empty To list writes no To field", () => {
    const written = testMail().compose({ from: sean, to: [], cc: [mary] })({ doc });
    expect(header(written, "To")).toBeUndefined();
    expect(header(written, "Cc")).toBe("Mary Smith <mary@example.net>");
  });

  test("a display name with a special is a quoted string", () => {
    const from = { ...sean, name: "Silvius, Sean" };
    expect(header(testMail().compose({ from, to: [mary] })({ doc }), "From")).toBe(
      '"Silvius, Sean" <sean@rafters.studio>',
    );
  });

  test("a display name of only spaces is no name", () => {
    const from = { ...sean, name: "   " };
    expect(header(testMail().compose({ from, to: [mary] })({ doc }), "From")).toBe(
      "sean@rafters.studio",
    );
  });
});

describe("content a template plugin rendered", () => {
  const compose = () => testMail().compose({ from: sean, to: [mary] });

  test("text with CR, LF and CRLF line breaks is written with CRLF only", () => {
    const message = text(compose()({ html: "<p>x</p>", text: "one\rtwo\nthree\r\nfour" }));
    expect(message).not.toMatch(/\r(?!\n)|(?<!\r)\n/);
    expect(message).toContain("\r\none\r\ntwo\r\nthree\r\nfour\r\n");
  });

  test('a text line ending in a tab ends in "=09"', () => {
    const message = text(compose()({ html: "<p>x</p>", text: "Your code:\t\n482913" }));
    expect(message).toContain("\r\nYour code:=09\r\n482913\r\n");
  });
});

describe("what the writer refuses, drawing no entropy", () => {
  const to = [mary];

  test.each([
    [
      "HTML over 90,000 bytes once encoded",
      { from: sean, to },
      { doc: [{ p: ["x".repeat(90_000)] }] },
      "too-large",
      "content",
      "the HTML part is over 90,000 bytes once encoded",
    ],
    [
      "a document with no text",
      { from: sean, to },
      { doc: [{ p: ["    "] }] },
      "no-text",
      "doc",
      "every message needs a text part",
    ],
    [
      "template content with no text",
      { from: sean, to },
      { html: "<p>Your code is 482913</p>", text: "" },
      "no-text",
      "text",
      "every message needs a text part",
    ],
    [
      "a header word too long to fold under 998",
      { from: sean, to, subject: "a".repeat(1000) },
      { doc },
      "word-too-long",
      "subject",
      "has a word too long for 998 characters",
    ],
    [
      "an address that is not US-ASCII",
      { from: sean, to: [box("josé", "ejemplo.es")] },
      { doc },
      "address",
      "to[0].addr.local",
      "addresses must be US-ASCII dot-atom text",
    ],
    [
      "a key mail does not define",
      { from: sean, to, priority: "high" },
      { doc },
      "invalid",
      "priority",
      "does not match its schema",
    ],
    [
      "a field of the wrong kind",
      { from: sean, to: "mary@example.net" },
      { doc },
      "invalid",
      "to",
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

  test("a reply and a forward carry theirs", () => {
    expect(writeCase("reply").envelope).toEqual({
      from: "mary@example.net",
      to: [`${john.addr.local}@${john.addr.domain}`],
    });
    expect(writeCase("forward").envelope).toEqual({
      from: "mary@example.net",
      to: ["j-brown@other.example"],
    });
  });
});
