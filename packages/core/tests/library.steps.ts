// What a developer does with the library, one scenario each (NFR-MAIL-002): the steps of
// library.feature, run against readMessage and the readers of packages/test-readers.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { readBack } from "@rafters/mail-test-readers";
import { expect } from "vite-plus/test";
import { z } from "zod";
import { createMasker } from "../src/masked/index.ts";
import { createMail, type Written } from "../src/message/index.ts";
import { binary, partText, readMessage, section, type Read } from "../src/read/index.ts";
import { domainSchema, type MailboxAddress } from "../src/receive/index.ts";
import { testMail, text, writeCase } from "./cases.ts";
import { createRandom, now } from "./env.ts";
import masked from "./fixtures/masked.json" with { type: "json" };
import { parent } from "./fixtures/parents.ts";
import { jane, john, mary, sean } from "./fixtures/people.ts";
import { encode, FIXTURES } from "./fixtures/read.ts";

/** What postal-mime, mailparser and Python's email package each read back. */
type Reads = Awaited<ReturnType<typeof readBack>>;

/** The bytes of one reading fixture. */
function bytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`${name}.eml`, FIXTURES)));
}

/** One reading fixture, read with readMessage. */
const read = (name: string): Read => readMessage(bytes(name));

/** The names of a read's fields, in order. */
const names = (r: Read) => r.fields.map((f) => f.name);

/** What the HTML holds inside its article wrapper. */
function insideWrapper(html: string | null): string {
  return (html ?? "")
    .replace(/^.*?<div role="article"[^>]*>/s, "")
    .replace(/<\/div><\/body><\/html>$/, "");
}

/** The words a person sees in the HTML part: its text between the tags, entities read. */
function htmlWords(html: string | null): string[] {
  return insideWrapper(html)
    .replace(/<\/(p|li)>|<br>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .split(/\s+/)
    .filter((word) => word !== "");
}

/** The words of the text part, without a list's dashes and the address that follows a link's text. */
function textWords(plain: string | null): string[] {
  return (plain ?? "")
    .split(/\s+/)
    .filter((word) => word !== "" && word !== "-" && !/^\(https?:\/\/\S+\)$/.test(word));
}

// What Python email (compat32) finds in the six writer goldens (research 01a19b44).
const oracle = z
  .record(
    z.string(),
    z.object({
      leaves: z.array(
        z.object({
          path: z.string(),
          type: z.string(),
          raw: z.string().nullable(),
          text: z.string().nullable(),
        }),
      ),
    }),
  )
  .parse(JSON.parse(readFileSync(new URL("oracle.json", FIXTURES), "utf8")));

const hidden = { addr: { local: "hidden", domain: "example.net" } };
const hello = [{ p: ["Hello."] }];

const feature = await loadFeature(new URL("./library.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario }) => {
  Scenario("A developer reads a message's header fields", ({ Given, When, Then }) => {
    const fixtures = ["a4-trace", "a3-resent", "m2-two-subjects"] as const;
    let stored: Uint8Array[];
    let reads: Read[];

    Given("the reading fixtures a4-trace, a3-resent and m2-two-subjects, as bytes", () => {
      stored = fixtures.map(bytes);
    });

    When("the developer reads each with readMessage", () => {
      reads = stored.map((message) => readMessage(message));
    });

    Then(
      "each message's fields are given in the order written, a repeated field is kept and reported, and a folded field is read as one line",
      () => {
        const [trace, resent, subjects] = reads;
        expect(trace && names(trace)).toEqual([
          "Received",
          "Received",
          "From",
          "To",
          "Subject",
          "Date",
          "Message-ID",
        ]);
        expect(resent && names(resent)).toEqual([
          "Resent-From",
          "Resent-To",
          "Resent-Date",
          "Resent-Message-ID",
          "From",
          "To",
          "Subject",
          "Date",
          "Message-ID",
        ]);
        expect(subjects?.fields.filter((f) => f.name === "Subject").map((f) => f.value)).toEqual([
          "first",
          "second",
        ]);
        expect(subjects?.problems).toContainEqual({
          code: "repeated-field",
          field: "subject",
          detail: "2 times",
        });
        // The first Received field of A.4 is folded over six lines.
        expect(trace?.fields[0]?.value).toBe(
          "from x.y.test   by example.net   via TCP   with ESMTP   id ABC12345   for <mary@example.net>;  21 Nov 1997 10:05:43 -0600",
        );
      },
    );
  });

  Scenario("A developer reads a message's addresses", ({ Given, When, Then }) => {
    const fixtures = [
      "a1.2-mailboxes",
      "a1.3-groups",
      "a6.1-obs-address",
      "a6.3-obs-ws",
      "a5-oddities",
      "m6-garbage-address",
    ];
    let reads: Read[];

    Given("the reading fixtures with mailboxes, groups, obsolete forms and comments", () => {
      // read takes each fixture by name.
    });

    When("the developer reads each with readMessage", () => {
      reads = fixtures.map(read);
    });

    Then(
      "each address is read as RFC 5322 defines it, and an address that cannot be read is null with a problem naming its field",
      () => {
        const [mailboxes, groups, obsAddress, obsSpace, comments, garbage] = reads;
        expect(mailboxes?.to).toEqual([
          { name: "Mary Smith", local: "mary", domain: "x.test" },
          { name: null, local: "jdoe", domain: "example.org" },
          { name: "Who?", local: "one", domain: "y.test" },
        ]);
        expect(mailboxes?.cc?.[1]).toEqual({
          name: 'Giant; "Big" Box',
          local: "sysservices",
          domain: "example.net",
        });
        expect(groups?.to).toEqual([
          {
            group: "A Group",
            members: [
              { name: "Ed Jones", local: "c", domain: "a.test" },
              { name: null, local: "joe", domain: "where.test" },
              { name: "John", local: "jdoe", domain: "one.test" },
            ],
          },
        ]);
        expect(groups?.cc).toEqual([{ group: "Undisclosed recipients", members: [] }]);
        // Obsolete forms: a route, an empty list element and a spaced dot; white space in a name.
        expect(obsAddress?.to).toEqual([
          { name: "Mary Smith", local: "mary", domain: "example.net" },
          { name: null, local: "jdoe", domain: "test.example" },
        ]);
        expect(obsSpace?.from).toEqual([
          { name: "John Doe", local: "jdoe", domain: "machine.example" },
        ]);
        // Comments are no part of an address.
        expect(comments?.from).toEqual([{ name: "Pete", local: "pete", domain: "silly.test" }]);
        expect(comments?.to).toEqual([
          {
            group: "A Group",
            members: [
              { name: "Chris Jones", local: "c", domain: "public.example" },
              { name: null, local: "joe", domain: "example.org" },
              { name: "John", local: "jdoe", domain: "one.test" },
            ],
          },
        ]);
        expect(comments?.cc).toEqual([{ group: "Hidden recipients", members: [] }]);
        expect(garbage?.from).toBeNull();
        expect(garbage?.problems).toContainEqual({
          code: "unparsed-value",
          field: "from",
          detail: "<<<>>> ,,, @@@",
        });
      },
    );
  });

  Scenario("A developer reads a message's identifiers", ({ Given, When, Then }) => {
    const fixtures = ["a2-3-reply", "a6.3-obs-ws", "a5-oddities", "r4-one-each"];
    let reads: Read[];

    Given("the reading fixtures with Message-ID, In-Reply-To and References", () => {
      // read takes each fixture by name.
    });

    When("the developer reads each with readMessage", () => {
      reads = fixtures.map(read);
    });

    Then(
      "each identifier is given without angle brackets, and one that cannot be read is null with a problem naming its field",
      () => {
        const [reply, obsolete, oddities, unreadable] = reads;
        expect(reply?.messageId).toBe("abcd.1234@local.machine.test");
        expect(reply?.inReplyTo).toEqual(["3456@example.net"]);
        expect(reply?.references).toEqual(["1234@local.machine.example", "3456@example.net"]);
        expect(obsolete?.messageId).toBe("1234@local.machine.example");
        expect(oddities?.messageId).toBe("testabcd.1234@silly.test");
        // r4-one-each holds two identifiers in Message-ID and one without "@" in In-Reply-To.
        expect(unreadable?.messageId).toBeNull();
        expect(unreadable?.inReplyTo).toBeNull();
        expect(unreadable?.problems).toEqual(
          expect.arrayContaining([
            { code: "unparsed-value", field: "message-id", detail: "<1@x.test> <2@x.test>" },
            { code: "unparsed-value", field: "in-reply-to", detail: "<no-at-sign>" },
          ]),
        );
      },
    );
  });

  Scenario("A developer reads a message's date", ({ Given, When, Then }) => {
    const fixtures = ["a1.1-simple", "a5-oddities", "a6.2-obs-date", "a6.3-obs-ws", "m5-feb30"];
    let reads: Read[];

    Given("the reading fixtures with current, obsolete and impossible dates", () => {
      // read takes each fixture by name.
    });

    When("the developer reads each with readMessage", () => {
      reads = fixtures.map(read);
    });

    Then(
      "a real date is given as its instant, and a date that is not real has no instant and a problem saying why",
      () => {
        const dates = Object.fromEntries(fixtures.map((name, i) => [name, reads[i]?.date]));
        expect(dates).toEqual({
          "a1.1-simple": { instant: new Date("1997-11-21T15:55:06Z"), zone: "-0600" },
          "a5-oddities": { instant: new Date("1969-02-14T03:02:00Z"), zone: "-0330" },
          "a6.2-obs-date": { instant: new Date("1997-11-21T09:55:06Z"), zone: "GMT" },
          "a6.3-obs-ws": { instant: new Date("1997-11-21T15:55:06Z"), zone: "-0600" },
          "m5-feb30": { instant: null, problem: "not a day of that month" },
        });
        expect(reads.at(-1)?.problems).toContainEqual({
          code: "invalid-date",
          field: "date",
          detail: "not a day of that month",
        });
      },
    );
  });

  Scenario("A developer reads a malformed message", ({ Given, When, Then }) => {
    const fixtures = [
      "m1-no-date-no-from",
      "m2-two-subjects",
      "m3-bare-lf",
      "m4-long-line",
      "m5-feb30",
      "m6-garbage-address",
      "m7-no-colon-line",
    ] as const;
    let stored: Uint8Array[];
    let attempts: (() => Read)[];

    Given("the malformed reading fixtures", () => {
      stored = fixtures.map(bytes);
    });

    When("the developer reads each with readMessage", () => {
      attempts = stored.map((message) => () => readMessage(message));
    });

    Then(
      "no read throws, what could be read is given, and each thing that could not is reported as a problem",
      () => {
        for (const attempt of attempts) expect(attempt).not.toThrow();
        const [none, twice, bare, long, feb30, garbage, colon] = attempts.map((attempt) =>
          attempt(),
        );
        expect([none?.date, none?.from]).toEqual([null, null]);
        expect(none?.subject).toBe("no originator");
        expect(none?.problems).toEqual([
          { code: "missing-required", field: "date", detail: "absent" },
          { code: "missing-required", field: "from", detail: "absent" },
        ]);
        expect(twice?.subject).toBe("first");
        expect(twice?.problems.map((p) => p.code)).toEqual(["repeated-field"]);
        expect(bare?.subject).toBe("bare lf");
        expect(bare?.problems).toEqual([
          { code: "bare-line-break", field: null, detail: "a CR or LF outside a CRLF pair" },
        ]);
        expect(long?.subject).toHaveLength(2000);
        expect(long?.problems.map((p) => p.code)).toEqual(["line-too-long"]);
        expect(feb30?.subject).toBe("bad date");
        expect(feb30?.problems.map((p) => p.code)).toEqual(["invalid-date"]);
        expect(garbage?.date?.instant).toEqual(new Date("2026-03-02T10:00:00Z"));
        expect(garbage?.problems.map((p) => [p.code, p.field])).toEqual([
          ["unparsed-value", "from"],
          ["unparsed-value", "to"],
        ]);
        expect(colon?.from).toEqual([{ name: null, local: "a", domain: "x.test" }]);
        expect(colon?.date?.instant).toEqual(new Date("2026-03-02T10:00:00Z"));
        expect(colon?.problems).toEqual([
          { code: "no-colon", field: null, detail: "this line has no colon" },
        ]);
      },
    );
  });

  Scenario("A developer reads a message's parts", ({ Given, When, Then }) => {
    let goldens: [string, Uint8Array][];
    let deep: Uint8Array;
    let found: { at: string; type?: string; raw?: string; text?: string }[];
    let deepRead: () => Read;

    Given("the six writer goldens and a message nested 5,000 deep", () => {
      goldens = Object.keys(oracle).map((name) => [name, bytes(name)]);
      deep = encode(
        "From: a@x.test\r\nContent-Type: message/rfc822\r\n\r\n".repeat(5000) +
          "From: a@x.test\r\n\r\nbody\r\n",
      );
    });

    When("the developer reads each with readMessage and decodes its parts", () => {
      found = goldens.flatMap(([name, message]) => {
        const { root } = readMessage(message);
        const all = binary(message);
        return (oracle[name]?.leaves ?? []).map(({ path, text: decoded }) => {
          const part = section(root, path);
          if (part === null) return { at: `${name} ${path}` };
          return {
            at: `${name} ${path}`,
            type: part.type,
            raw: all.slice(part.body.start, part.body.end),
            ...(decoded === null ? {} : { text: partText(all, part) }),
          };
        });
      });
      deepRead = () => readMessage(deep);
    });

    Then(
      "every part is where Python email finds it, with the same type, bytes and decoded text, and the deep message is read without throwing",
      () => {
        expect(goldens.map(([name]) => name)).toHaveLength(6);
        expect(found).toEqual(
          Object.entries(oracle).flatMap(([name, { leaves }]) =>
            leaves.map(({ path, type, raw, text: decoded }) => ({
              at: `${name} ${path}`,
              type,
              raw,
              ...(decoded === null ? {} : { text: decoded }),
            })),
          ),
        );
        expect(deepRead).not.toThrow();
      },
    );
  });

  Scenario(
    "A developer writes a message and every reader reads it back",
    ({ Given, When, Then }) => {
      const subject = "Café — 日本語の件名";
      const filename =
        "Informe trimestral de ventas y márgenes por región — versión definitiva revisada por José Núñez.pdf";
      let mail: ReturnType<typeof createMail>;
      let reads: Reads;

      Given("a mail made with createMail for rafters.studio", () => {
        mail = testMail();
      });

      When(
        "the developer writes a message with a non-ASCII sender, a text and an HTML part, and an attachment with a long non-ASCII filename",
        async () => {
          const written = mail.compose({
            from: { name: "José Núñez", addr: { local: "jose", domain: "example.es" } },
            to: [mary],
            subject,
            attachments: [{ filename, type: "application/pdf", content: new Uint8Array(3000) }],
          })({ doc: [{ p: ["Hola María,"] }, { p: ["¿Nos vemos en el café?"] }] });
          reads = await readBack(written.bytes);
        },
      );

      Then(
        "each reader reads the sender, the subject, both parts and the attachment exactly as written",
        () => {
          const html =
            `<!DOCTYPE html><html lang="en" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${subject}</title></head>` +
            `<body style="margin:0"><div role="article" aria-label="${subject}" lang="en" dir="ltr" style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">` +
            '<p style="margin:1em 0">Hola María,</p><p style="margin:1em 0">¿Nos vemos en el café?</p></div></body></html>';
          for (const [reader, read] of Object.entries(reads)) {
            expect(read.from, reader).toEqual([{ name: "José Núñez", address: "jose@example.es" }]);
            expect(read.subject, reader).toBe(subject);
            expect(read.textBeforeHtml, reader).toBe(true);
            expect(read.text, reader).toBe("Hola María,\n\n¿Nos vemos en el café?\n");
            expect(read.html, reader).toBe(html);
            expect(read.attachments, reader).toEqual([{ filename, size: 3000 }]);
          }
        },
      );
    },
  );

  Scenario("Every written message has its own Message-ID", ({ Given, When, Then }) => {
    let mail: ReturnType<typeof createMail>;
    let written: Written[];
    let reads: Reads;

    Given("a mail made with createMail for rafters.studio", () => {
      // The platform's entropy and clock: no two of these messages may share an id.
      mail = createMail({ domain: "rafters.studio" });
    });

    When("the developer writes ten thousand messages", async () => {
      const compose = mail.compose({ from: sean, to: [mary], subject: "Saying Hello" });
      written = Array.from({ length: 10_000 }, () => compose({ doc: hello }));
      reads = await readBack(written[0]?.bytes ?? new Uint8Array());
    });

    Then(
      'the ten thousand Message-IDs are all different, each ends in "@rafters.studio", and each reader reads the first as compose returned it',
      () => {
        const ids = written.map((one) => one.messageId);
        expect(new Set(ids).size).toBe(10_000);
        expect(ids.filter((id) => !id.endsWith("@rafters.studio"))).toEqual([]);
        for (const [reader, read] of Object.entries(reads)) {
          expect(read.messageId, reader).toBe(ids[0]);
        }
      },
    );
  });

  Scenario("A reply threads under its parent", ({ Given, When, Then }) => {
    let parents: ReturnType<typeof parent>[];
    let reads: Reads[];

    Given("the parents a2-1 and a2-2 of RFC 5322 A.2", () => {
      parents = [parent("a2-1"), parent("a2-2")];
    });

    When("a developer replies to each with replyTo", async () => {
      const [first, second] = parents.map((p) => testMail().replyTo(p));
      reads = await Promise.all([
        readBack(first?.({ from: mary, doc: hello }).bytes ?? new Uint8Array()),
        readBack(second?.({ from: john, doc: hello }).bytes ?? new Uint8Array()),
      ]);
    });

    Then(
      "each reader reads the In-Reply-To and References that RFC 5322 A.2 shows for that reply",
      () => {
        const [second, third] = reads;
        // The second message of A.2 replies to the first, and the third to the second.
        for (const [reader, read] of Object.entries(second ?? {})) {
          expect(read.inReplyTo, reader).toEqual(["1234@local.machine.example"]);
          expect(read.references, reader).toEqual(["1234@local.machine.example"]);
        }
        for (const [reader, read] of Object.entries(third ?? {})) {
          expect(read.inReplyTo, reader).toEqual(["3456@example.net"]);
          expect(read.references, reader).toEqual([
            "1234@local.machine.example",
            "3456@example.net",
          ]);
        }
        expect(reads.flatMap((r) => Object.keys(r))).toHaveLength(6);
      },
    );
  });

  Scenario("A reply goes to the person who should get it", ({ Given, When, Then }) => {
    let withReplyTo: ReturnType<typeof parent>;
    let without: ReturnType<typeof parent>;
    let reads: Reads[];

    Given("a parent with a Reply-To and a parent without one", () => {
      withReplyTo = parent("a2-2");
      without = parent("a2-1");
    });

    When("a developer replies to each with replyTo", async () => {
      reads = await Promise.all([
        readBack(testMail().replyTo(withReplyTo)({ from: john, doc: hello }).bytes),
        readBack(testMail().replyTo(without)({ from: mary, doc: hello }).bytes),
      ]);
    });

    Then(
      'the reply goes to the Reply-To where there is one and to the From otherwise, under "Re:" and the parent\'s subject',
      () => {
        const [toReplyTo, toFrom] = reads;
        for (const [reader, read] of Object.entries(toReplyTo ?? {})) {
          expect(read.to, reader).toEqual([
            { name: "Mary Smith: Personal Account", address: "smith@home.example" },
          ]);
          // The parent's subject is already "Re: Saying Hello".
          expect(read.subject, reader).toBe("Re: Saying Hello");
        }
        for (const [reader, read] of Object.entries(toFrom ?? {})) {
          expect(read.to, reader).toEqual([{ name: "John Doe", address: "jdoe@machine.example" }]);
          expect(read.subject, reader).toBe("Re: Saying Hello");
        }
        expect(reads.flatMap((r) => Object.keys(r))).toHaveLength(6);
      },
    );
  });

  Scenario("A reply to all copies everyone once", ({ Given, When, Then }) => {
    const ann = { name: "Ann", addr: { local: "ann", domain: "example.org" } };
    const bob = { addr: { local: "bob", domain: "example.org" } };
    let p: Parameters<ReturnType<typeof createMail>["replyTo"]>[0];
    let reads: Reads;

    Given(
      "a parent with several recipients, one of them named twice and one of them the person replying",
      () => {
        p = {
          from: [john],
          to: [mary, ann, bob],
          cc: [{ addr: { local: "ann", domain: "EXAMPLE.org" } }],
          doc: hello,
        };
      },
    );

    When("that person replies to all with replyTo", async () => {
      reads = await readBack(testMail().replyTo(p)({ from: mary, all: true, doc: hello }).bytes);
    });

    Then(
      "the reply goes to the sender and copies every other recipient once, and never the person replying",
      () => {
        for (const [reader, read] of Object.entries(reads)) {
          expect(read.to, reader).toEqual([{ name: "John Doe", address: "jdoe@machine.example" }]);
          expect(read.cc, reader).toEqual([
            { name: "Ann", address: "ann@example.org" },
            { name: "", address: "bob@example.org" },
          ]);
        }
      },
    );
  });

  Scenario("A blind copy is never revealed", ({ Given, When, Then }) => {
    let mail: ReturnType<typeof createMail>;
    let written: Written;
    let reads: Reads;

    Given("a mail made with createMail for rafters.studio", () => {
      mail = testMail();
    });

    When("the developer writes a message with a blind copy", async () => {
      written = mail.compose({ from: sean, to: [mary], cc: [john], bcc: [hidden] })({ doc: hello });
      reads = await readBack(written.bytes);
    });

    Then("the message names the blind copy nowhere, and no reader finds it in To or Cc", () => {
      expect(text(written)).not.toMatch(/^Bcc:/im);
      expect(text(written)).not.toContain("hidden");
      for (const [reader, read] of Object.entries(reads)) {
        expect(read.to, reader).toEqual([{ name: "Mary Smith", address: "mary@example.net" }]);
        expect(read.cc, reader).toEqual([{ name: "John Doe", address: "jdoe@machine.example" }]);
      }
    });
  });

  Scenario(
    "A person's document arrives as the same words in HTML and in text",
    ({ Given, When, Then }) => {
      const subjects = {
        plain: "Saying Hello",
        link: "Getting started",
        rich: "Notes",
        rtl: "שלום",
      };
      let cases: string[];
      let reads: Reads[];

      Given("the plain, link, rich and right-to-left writer cases", () => {
        cases = Object.keys(subjects);
      });

      When("the developer writes each with compose", async () => {
        reads = await Promise.all(cases.map((name) => readBack(writeCase(name).bytes)));
      });

      Then(
        "each reader shows the same words in the HTML part and the text part, right-to-left text and a non-ASCII subject kept",
        () => {
          const shown = reads.flatMap((byReader, i) =>
            Object.entries(byReader).map(([reader, read]) => ({
              at: `${cases[i]} ${reader}`,
              read,
            })),
          );
          expect(shown).toHaveLength(12);
          for (const { at, read } of shown) {
            expect(htmlWords(read.html).length, at).toBeGreaterThan(0);
            expect(textWords(read.text), at).toEqual(htmlWords(read.html));
          }
          expect(reads.map((byReader) => Object.values(byReader).map((r) => r.subject))).toEqual(
            Object.values(subjects).map((subject) => [subject, subject, subject]),
          );
          for (const [reader, read] of Object.entries(reads[3] ?? {})) {
            expect(textWords(read.text), reader).toEqual(["שלום", "עולם"]);
            expect(read.html, reader).toContain('<html lang="he" dir="rtl">');
          }
        },
      );
    },
  );

  Scenario("A reply quotes its parent", ({ Given, When, Then }) => {
    let p: ReturnType<typeof parent>;
    let reads: Reads;

    Given("the parent a2-1", () => {
      p = parent("a2-1");
    });

    When("a developer replies to it with replyTo", async () => {
      const reply = { from: mary, doc: [{ p: ["This is a reply to your hello."] }] };
      reads = await readBack(testMail().replyTo(p)(reply).bytes);
    });

    Then(
      "each reader shows the parent's words quoted under a line naming who wrote them and when",
      () => {
        for (const [reader, read] of Object.entries(reads)) {
          expect(read.text, reader).toBe(
            [
              "This is a reply to your hello.",
              "",
              "On Fri, 21 Nov 1997 09:55:06 -0600, John Doe <jdoe@machine.example> wrote:",
              "> This is a message just to say hello.",
              '> So, "Hello".',
              "",
            ].join("\n"),
          );
          expect(read.html, reader).toMatch(
            /On Fri, 21 Nov 1997 09:55:06 -0600, John Doe &lt;jdoe@machine\.example&gt; wrote:<br><\/div><blockquote[^>]*><p[^>]*>This is a message just to say hello\.<br>So, &quot;Hello&quot;\.<\/p><\/blockquote>/,
          );
        }
      },
    );
  });

  Scenario("A forward shows the original in full", ({ Given, When, Then }) => {
    let p: ReturnType<typeof parent>;
    let written: Written;
    let reads: Reads;

    Given("the parent a2-1 with an attachment", () => {
      p = parent("a2-1-att");
    });

    When("a developer forwards it with forward, attaching the original", async () => {
      written = testMail().forward(p)({
        from: mary,
        to: [jane],
        doc: [{ p: ["Forwarding this along."] }],
        attach: true,
      });
      reads = await readBack(written.bytes);
    });

    Then(
      "each reader shows the original's header block and words unquoted, reads its attachment, and finds the original attached byte for byte",
      () => {
        const block = [
          "---------- Forwarded message ---------",
          "From: John Doe <jdoe@machine.example>",
          "Date: Fri, 21 Nov 1997 09:55:06 -0600",
          "Subject: Saying Hello",
          "To: Mary Smith <mary@example.net>",
        ];
        const words = ["This is a message just to say hello.", 'So, "Hello".'];
        for (const [reader, read] of Object.entries(reads)) {
          expect(read.text, reader).toBe(
            ["Forwarding this along.", "", ...block, "", ...words, ""].join("\n"),
          );
          expect(htmlWords(read.html), reader).toEqual(textWords(read.text));
          expect(read.html, reader).not.toMatch(/<blockquote/i);
          expect(read.attachments, reader).toEqual([
            { filename: "résumé de José.pdf", size: 3000 },
          ]);
        }
        // The readers of packages/test-readers leave a message/rfc822 part out of what they
        // report, so the attached original is found in the bytes they read.
        const message = text(written);
        const head =
          'Content-Type: message/rfc822\r\nContent-Disposition: attachment; filename="forwarded.eml"\r\n\r\n';
        const start = message.indexOf(head) + head.length;
        expect(start).toBeGreaterThan(head.length);
        const attached = message.slice(start, message.indexOf("\r\n--=_mail_", start));
        expect(Buffer.from(attached, "latin1")).toEqual(Buffer.from(p.raw ?? []));
      },
    );
  });

  Scenario("A developer makes masked addresses", ({ Given, When, Then }) => {
    const styles = [
      { form: "words", separator: "camel" },
      { form: "words", separator: "underscore" },
      { form: "words", separator: "period" },
      { form: "words-digits", separator: "camel" },
      { form: "words-digits", separator: "underscore" },
      { form: "words-digits", separator: "period" },
    ] as const;
    let domain: z.infer<typeof domainSchema>;
    let made: MailboxAddress[];

    Given("the domain rafters.studio with masking on", () => {
      domain = domainSchema.parse({
        name: "rafters.studio",
        postmaster: "mbx-ops",
        catchAll: null,
        masking: true,
      });
    });

    When("the developer makes an address in each style with createMasker", async () => {
      const directory = { domain: async () => domain, address: async () => null };
      made = [];
      for (const style of styles) {
        const mask = createMasker({ directory, random: createRandom(), now });
        made.push(await mask({ mailbox: "mbx-sean", domain, style, label: "bike shop" }));
      }
    });

    Then(
      "each address is given in its shown form and its canonical form, switched on, with its label",
      () => {
        expect(made).toEqual(
          styles.map(({ form, separator }) => {
            const [first] = masked[`${form}/${separator}`];
            return {
              local: first?.local,
              domain: "rafters.studio",
              mailbox: "mbx-sean",
              enabled: true,
              mask: { shown: first?.shown, label: "bike shop", createdAt: now() },
            };
          }),
        );
      },
    );
  });

  Scenario("A written message carries the envelope to send it to", ({ Given, When, Then }) => {
    let mail: ReturnType<typeof createMail>;
    let written: Written;

    Given("a mail made with createMail for rafters.studio", () => {
      mail = testMail();
    });

    When("the developer writes a message with a To, a Cc and a blind copy", () => {
      written = mail.compose({ from: sean, to: [mary], cc: [john], bcc: [hidden] })({ doc: hello });
    });

    Then(
      "the envelope names every recipient, the blind copy included, and the bytes do not name the blind copy",
      () => {
        expect(written.envelope).toEqual({
          from: "sean@rafters.studio",
          to: ["mary@example.net", "jdoe@machine.example", "hidden@example.net"],
        });
        expect(text(written)).not.toContain("hidden");
      },
    );
  });
});
