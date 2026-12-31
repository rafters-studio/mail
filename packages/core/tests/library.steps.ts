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
import { bytes, encode, FIXTURES } from "./fixtures/read.ts";

/** What postal-mime, mailparser and Python's email package each read back. */
type Reads = Awaited<ReturnType<typeof readBack>>;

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
  Scenario("A developer reads a message", ({ Given, When, Then }) => {
    const fixtures = ["a4-trace", "m2-two-subjects", "a1.3-groups", "a2-3-reply"];
    let stored: Uint8Array[];
    let goldens: [string, Uint8Array][];
    let reads: Read[];
    let found: { at: string; type?: string; raw?: string; text?: string }[];

    Given(
      "the reading fixtures a4-trace, m2-two-subjects, a1.3-groups and a2-3-reply, and the six writer goldens",
      () => {
        stored = fixtures.map(bytes);
        goldens = Object.keys(oracle).map((name) => [name, bytes(name)]);
      },
    );

    When("the developer reads each with readMessage and decodes its parts", () => {
      reads = stored.map((message) => readMessage(message));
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
    });

    Then(
      "its fields are given in the order written, its addresses, identifiers and date are read as RFC 5322 defines them, and every part is where the recorded output of Python email places it, with the same type, bytes and decoded text",
      () => {
        const [trace, subjects, groups, reply] = reads;
        expect(trace && names(trace)).toEqual([
          "Received",
          "Received",
          "From",
          "To",
          "Subject",
          "Date",
          "Message-ID",
        ]);
        // The first Received field of A.4 is folded over six lines.
        expect(trace?.fields[0]?.value).toBe(
          "from x.y.test   by example.net   via TCP   with ESMTP   id ABC12345   for <mary@example.net>;  21 Nov 1997 10:05:43 -0600",
        );
        expect(subjects?.fields.filter((f) => f.name === "Subject").map((f) => f.value)).toEqual([
          "first",
          "second",
        ]);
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
        expect(reply?.messageId).toBe("abcd.1234@local.machine.test");
        expect(reply?.inReplyTo).toEqual(["3456@example.net"]);
        expect(reply?.references).toEqual(["1234@local.machine.example", "3456@example.net"]);
        expect(reply?.date).toEqual({
          instant: new Date("1997-11-21T17:00:00Z"),
          zone: "-0600",
        });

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

    Given("the malformed reading fixtures, and a message nested 5,000 deep", () => {
      stored = fixtures.map(bytes);
      stored.push(
        encode(
          "From: a@x.test\r\nContent-Type: message/rfc822\r\n\r\n".repeat(5000) +
            "From: a@x.test\r\n\r\nbody\r\n",
        ),
      );
    });

    When("the developer reads each with readMessage", () => {
      attempts = stored.map((message) => () => readMessage(message));
    });

    Then(
      "no read throws, what could be read is given, and each thing that could not is reported as a problem",
      () => {
        for (const attempt of attempts) expect(attempt).not.toThrow();
        const [none, twice, bare, long, feb30, garbage, colon, deep] = attempts.map((attempt) =>
          attempt(),
        );
        expect(deep?.problems.map((p) => p.code)).toContain("too-deep");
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

  Scenario(
    "A developer writes a message and every reader reads it back",
    ({ Given, When, Then }) => {
      const subject = "Café — 日本語の件名";
      const filename =
        "Informe trimestral de ventas y márgenes por región — versión definitiva revisada por José Núñez.pdf";
      let mail: ReturnType<typeof createMail>;
      let reads: Reads;
      let ids: string[];

      Given("a mail made with createMail for rafters.studio", () => {
        // The platform's entropy and clock: the two messages may not share an id.
        mail = createMail({ domain: "rafters.studio" });
      });

      When(
        "the developer writes a message with a non-ASCII sender, a text and an HTML part, and two attachments, one with a long non-ASCII filename, and then writes it again",
        async () => {
          const compose = mail.compose({
            from: { name: "José Núñez", addr: { local: "jose", domain: "example.es" } },
            to: [mary],
            subject,
            attachments: [
              { filename, type: "application/pdf", content: new Uint8Array(3000) },
              {
                filename: "data.bin",
                type: "application/octet-stream",
                content: new Uint8Array(20),
              },
            ],
          });
          const content = { doc: [{ p: ["Hola María,"] }, { p: ["¿Nos vemos en el café?"] }] };
          const written = compose(content);
          ids = [written.messageId, compose(content).messageId];
          reads = await readBack(written.bytes);
        },
      );

      Then(
        "each reader reads the sender, the subject, both parts and both attachments exactly as written, and a Message-ID at rafters.studio that the second message does not share",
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
            expect(read.attachments, reader).toEqual([
              { filename, size: 3000 },
              { filename: "data.bin", size: 20 },
            ]);
            expect(read.messageId, reader).toBe(ids[0]);
          }
          expect(ids[0]).toMatch(/@rafters\.studio$/);
          expect(ids[1]).not.toBe(ids[0]);
        },
      );
    },
  );

  Scenario("A developer replies to a message", ({ Given, When, Then }) => {
    let parents: ReturnType<typeof parent>[];
    let reads: Reads[];

    Given(
      "the parents a2-1 and a2-2 of RFC 5322 A.2, the second with a Reply-To that names two people",
      () => {
        const second = parent("a2-2");
        const jb = { ...jane, name: 'Jane "JB" Brown' };
        parents = [parent("a2-1"), { ...second, replyTo: [...(second.replyTo ?? []), jb] }];
      },
    );

    When("a developer replies to each with replyTo", async () => {
      const [first, second] = parents.map((p) => testMail().replyTo(p));
      const doc = [{ p: ["This is a reply to your hello."] }];
      reads = await Promise.all([
        readBack(first?.({ from: mary, doc }).bytes ?? new Uint8Array()),
        readBack(second?.({ from: john, doc: hello }).bytes ?? new Uint8Array()),
      ]);
    });

    Then(
      "each reader shows the reply going to the Reply-To where there is one and to the From otherwise, under \"Re:\" and the parent's subject, with the In-Reply-To and References that RFC 5322 A.2 shows, and the parent's words quoted under a line naming who wrote them and when",
      () => {
        // The second message of A.2 replies to the first, and the third to the second.
        const [second, third] = reads;
        for (const [reader, read] of Object.entries(second ?? {})) {
          expect(read.to, reader).toEqual([{ name: "John Doe", address: "jdoe@machine.example" }]);
          expect(read.subject, reader).toBe("Re: Saying Hello");
          expect(read.inReplyTo, reader).toEqual(["1234@local.machine.example"]);
          expect(read.references, reader).toEqual(["1234@local.machine.example"]);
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
        for (const [reader, read] of Object.entries(third ?? {})) {
          expect(read.to, reader).toEqual([
            { name: "Mary Smith: Personal Account", address: "smith@home.example" },
            { name: 'Jane "JB" Brown', address: "j-brown@other.example" },
          ]);
          // The parent's subject is already "Re: Saying Hello".
          expect(read.subject, reader).toBe("Re: Saying Hello");
          expect(read.inReplyTo, reader).toEqual(["3456@example.net"]);
          expect(read.references, reader).toEqual([
            "1234@local.machine.example",
            "3456@example.net",
          ]);
          expect(read.text, reader).toBe(
            [
              "Hello.",
              "",
              "On Fri, 21 Nov 1997 10:01:10 -0600, Mary Smith <mary@example.net> wrote:",
              "> This is a reply to your hello.",
              "",
            ].join("\n"),
          );
          expect(read.html, reader).toMatch(
            /On Fri, 21 Nov 1997 10:01:10 -0600, Mary Smith &lt;mary@example\.net&gt; wrote:<br><\/div><blockquote[^>]*><p[^>]*>This is a reply to your hello\.<\/p><\/blockquote>/,
          );
        }
        expect(reads.flatMap((r) => Object.keys(r))).toHaveLength(6);
      },
    );
  });

  Scenario(
    "A reply to all copies everyone once, and a plain reply copies nobody",
    ({ Given, When, Then }) => {
      const ann = { name: "Ann", addr: { local: "ann", domain: "example.org" } };
      const bob = { addr: { local: "bob", domain: "example.org" } };
      const carol = { addr: { local: "carol", domain: "example.org" } };
      const dan = { addr: { local: "dan", domain: "example.org" } };
      let p: Parameters<ReturnType<typeof createMail>["replyTo"]>[0];
      let reads: Reads;
      let plain: Written;

      Given(
        "a parent with several recipients, one of them named twice and one of them the person replying",
        () => {
          p = {
            from: [john],
            to: [mary, ann, { group: "Friends", members: [bob, carol] }],
            cc: [{ addr: { local: "ann", domain: "EXAMPLE.org" } }, dan],
            doc: hello,
          };
        },
      );

      When("that person replies to all with replyTo, and then to the sender alone", async () => {
        const reply = testMail().replyTo(p);
        reads = await readBack(reply({ from: mary, all: true, doc: hello }).bytes);
        plain = reply({ from: mary, doc: hello });
      });

      Then(
        "the first goes to the sender and copies every other recipient once, and never the person replying, and the second goes to the sender alone",
        () => {
          for (const [reader, read] of Object.entries(reads)) {
            expect(read.to, reader).toEqual([
              { name: "John Doe", address: "jdoe@machine.example" },
            ]);
            expect(read.cc, reader).toEqual([
              { name: "Ann", address: "ann@example.org" },
              { name: "", address: "bob@example.org" },
              { name: "", address: "carol@example.org" },
              { name: "", address: "dan@example.org" },
            ]);
          }
          expect(plain.envelope.to).toEqual(["jdoe@machine.example"]);
        },
      );
    },
  );

  Scenario("A blind copy is reached and never shown", ({ Given, When, Then }) => {
    let mail: ReturnType<typeof createMail>;
    let written: Written;
    let reads: Reads;

    Given("a mail made with createMail for rafters.studio", () => {
      mail = testMail();
    });

    When("the developer writes a message with a To, a Cc and a blind copy", async () => {
      written = mail.compose({ from: sean, to: [mary], cc: [john], bcc: [hidden] })({ doc: hello });
      reads = await readBack(written.bytes);
    });

    Then(
      "the envelope names every recipient, the blind copy included, while the message names the blind copy nowhere, and no reader finds it in To or Cc",
      () => {
        expect(written.envelope).toEqual({
          from: "sean@rafters.studio",
          to: ["mary@example.net", "jdoe@machine.example", "hidden@example.net"],
        });
        expect(text(written)).not.toMatch(/^Bcc:/im);
        expect(text(written)).not.toContain("hidden");
        for (const [reader, read] of Object.entries(reads)) {
          expect(read.to, reader).toEqual([{ name: "Mary Smith", address: "mary@example.net" }]);
          expect(read.cc, reader).toEqual([{ name: "John Doe", address: "jdoe@machine.example" }]);
        }
      },
    );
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

  Scenario("A forward shows the original in full", ({ Given, When, Then }) => {
    let p: ReturnType<typeof parent>;
    let written: Written;
    let without: Written;
    let reads: Reads;

    Given("the parent a2-1 with an attachment", () => {
      p = parent("a2-1-att");
    });

    When(
      "a developer forwards it with forward, attaching the original, and then without attaching it",
      async () => {
        const forward = testMail().forward(p);
        const doc = [{ p: ["Forwarding this along."] }];
        const input = { from: mary, to: [jane], cc: [john], bcc: [sean], doc };
        written = forward({ ...input, attach: true });
        without = forward(input);
        reads = await readBack(written.bytes);
      },
    );

    Then(
      "each reader shows the original's header block and words unquoted, and reads its attachment, and the original is attached byte for byte to the first message and not to the second, and both go to everyone the developer named",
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
        expect(text(without)).not.toContain("message/rfc822");
        for (const { envelope } of [written, without])
          expect(envelope.to).toEqual([
            "j-brown@other.example",
            "jdoe@machine.example",
            "sean@rafters.studio",
          ]);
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
});
