// What a person sending from a mail app does, against the session a host runs (RFC 6409 and
// form 01a19de8): each scenario is one whole send, through the octets a client writes.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { binary } from "../src/read/index.ts";
import type { SubmitSession } from "../src/submit/index.ts";
import { HOST, TRANSCRIPT, TRANSCRIPT_MESSAGE } from "./submit/goldens.ts";
import { type Fake, fakePorts, logIn, say, send, sentText, session } from "./submit/harness.ts";

const FROM = "From: sean@rafters.studio\r\n";
// Both fields a session would otherwise write, so what is handed on is what was sent.
const DATED = "Date: Mon, 2 Mar 2026 10:00:00 -0700\r\nMessage-ID: <kept@rafters.studio>\r\n";
const ENVELOPE = "MAIL FROM:<sean@rafters.studio>\r\nRCPT TO:<mary@example.net>\r\nDATA\r\n";

const SUBMIT = await loadFeature(new URL("./submit.feature", import.meta.url).pathname);

describeFeature(SUBMIT, ({ Scenario }) => {
  Scenario(
    "A person's mail app logs in and sends a message, however its bytes arrive",
    ({ Given, When, Then }) => {
      let whole: Fake;
      let bytewise: Fake;
      let replies: { whole: string[]; bytewise: string[] };

      Given("mail's submission session, and the client steps of its golden transcript", () => {
        whole = fakePorts();
        bytewise = fakePorts();
        replies = { whole: [], bytewise: [] };
      });

      When("a mail app sends each step, once whole and once one byte at a time", async () => {
        const first = session(whole.ports);
        // The first thing a mail app hears, before it says anything.
        expect(binary(first.greeting())).toBe(`220 ${HOST} ESMTP\r\n`);
        for (const { client } of TRANSCRIPT.turns) replies.whole.push(await say(first, client));
        const second = session(bytewise.ports);
        for (const { client } of TRANSCRIPT.turns) {
          let reply = "";
          for (const byte of client) reply += await say(second, byte);
          replies.bytewise.push(reply);
        }
      });

      Then("every response equals the golden, and the message is handed on once", () => {
        const golden = TRANSCRIPT.turns.map((turn) => turn.server);
        expect(replies.whole).toEqual(golden);
        expect(replies.bytewise).toEqual(golden);
        for (const fake of [whole, bytewise]) {
          expect(fake.submitted).toHaveLength(1);
          expect(sentText(fake.submitted[0])).toBe(TRANSCRIPT_MESSAGE);
        }
      });
    },
  );

  Scenario("Nobody sends without logging in", ({ Given, When, Then }) => {
    let fake: Fake;
    let s: SubmitSession;
    let replies: string[];

    Given("mail's submission session", () => {
      fake = fakePorts();
      s = session(fake.ports);
    });

    When("a client sends a message without logging in", async () => {
      replies = [];
      for (const line of ENVELOPE.split(/(?<=\r\n)/)) replies.push(await say(s, line));
    });

    Then("every command is refused, and nothing is handed on", () => {
      expect(replies).toEqual([
        "530 Authentication required\r\n",
        "503 Bad sequence\r\n",
        "503 Bad sequence\r\n",
      ]);
      expect(fake.submitted).toEqual([]);
    });
  });

  Scenario("A person sends only as their own addresses", ({ Given, When, Then }) => {
    let fake: Fake;
    let s: SubmitSession;
    let own: string;
    let theirs: string;

    Given("a person logged in to the submission session", async () => {
      fake = fakePorts();
      s = session(fake.ports);
      await logIn(s);
    });

    When("they send as one of their own addresses, and then as someone else's", async () => {
      own = await send(s, `From: alias@rafters.studio\r\n${DATED}\r\nBody\r\n`);
      theirs = await send(s, `From: ceo@rafters.studio\r\n${DATED}\r\nBody\r\n`);
    });

    Then("the first is accepted and the second is refused", () => {
      expect(own).toBe("250 Ok\r\n");
      expect(theirs).toBe("553 Not your address\r\n");
      expect(fake.submitted.map((input) => input.from)).toEqual(["alias@rafters.studio"]);
    });
  });

  Scenario(
    "Blind copies are reached and removed, and nothing else changes",
    ({ Given, When, Then }) => {
      const before = `${FROM}To: mary@example.net\r\n`;
      const after = `${DATED}\r\nBcc: this body line stays\r\n`;
      const everyone = ["mary@example.net", "one@example.org", "two@example.org"];
      let fake: Fake;
      let s: SubmitSession;
      let reply: string;

      Given("a person logged in to the submission session", async () => {
        fake = fakePorts();
        s = session(fake.ports);
        await logIn(s);
      });

      When(
        "they send a message with blind copies to every recipient, with a line that starts with a period",
        async () => {
          const blind = "Bcc: one@example.org\r\nBcc: two@example.org\r\n";
          // A client doubles the period that starts a line (RFC 5321 4.5.2).
          reply = await send(s, `${before}${blind}${after}..lead\r\n`, { to: everyone });
        },
      );

      Then(
        "the message is handed on for every recipient, it names no blind copy, and every other byte is as they sent it",
        () => {
          expect(reply).toBe("250 Ok\r\n");
          expect(fake.submitted[0]?.to).toEqual(everyone);
          expect(sentText(fake.submitted[0])).toBe(`${before}${after}.lead\r\n`);
        },
      );
    },
  );

  Scenario(
    "A message that hides commands is refused, and the session stays in step",
    ({ Given, When, Then }) => {
      let fake: Fake;
      let s: SubmitSession;
      let reply: string;

      Given("a person logged in to the submission session", async () => {
        fake = fakePorts();
        s = session(fake.ports);
        await logIn(s);
      });

      When(
        "they send a message whose body holds a line ending that could end the message early",
        async () => {
          await say(s, ENVELOPE);
          // The MAIL FROM is what a smuggler hopes a server reads as a command: here it is body text.
          const hidden = `${FROM}${DATED}\r\nhello\n.\nMAIL FROM:<x@y.z>\r\n`;
          reply = await say(s, `${hidden}.\r\nNOOP\r\n`);
        },
      );

      Then("the message is refused, and the next command is read as a command", () => {
        expect(reply).toBe("554 Bad message\r\n250 Ok\r\n");
        expect(fake.submitted).toEqual([]);
      });
    },
  );
});
