// What a person sending from a mail app does, against the session a host runs (RFC 6409 and
// form 01a19de8): each scenario is one whole send, through the octets a client writes.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:net";
import { fileURLToPath } from "node:url";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { z } from "zod";
import { createSubmission, type SubmitSession } from "../src/submit/index.ts";
import { now } from "./env.ts";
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

  Scenario("A real mail client sends through the session", ({ Given, When, Then }) => {
    const message = `${FROM}To: mary@example.net\r\n${DATED}Bcc: hidden@example.org\r\n\r\n.lead\r\n..two\r\n`;
    let fake: Fake;
    let server: Server;
    let address: { port: number };
    let stdout = "";
    let stderr = "";
    let code: unknown;

    Given("Python's smtplib against a local server hosting the session", async () => {
      fake = fakePorts();
      server = createServer((socket) => {
        const s = createSubmission({ ports: fake.ports, hostname: HOST, now });
        socket.write(s.greeting());
        socket.on("data", (chunk) => {
          void s.receive(chunk).then((reply) => {
            socket.write(reply);
            if (s.closed()) socket.end();
          });
        });
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      address = z.object({ port: z.number() }).parse(server.address());
    });

    When(
      "it logs in and sends a message with a blind copy and a line that starts with a period",
      async () => {
        const script = fileURLToPath(new URL("./submit/smtplib_client.py", import.meta.url));
        const child = spawn("python3", ["-I", script, String(address.port)]);
        child.stdout.on("data", (chunk) => (stdout += String(chunk)));
        child.stderr.on("data", (chunk) => (stderr += String(chunk)));
        child.stdin.end(
          JSON.stringify({
            from: "sean@rafters.studio",
            to: ["mary@example.net", "hidden@example.org"],
            message,
          }),
        );
        [code] = await once(child, "close");
        server.close();
      },
    );

    Then("the message is accepted and handed on as written, less its blind copy", () => {
      expect(stderr).toBe("");
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toEqual({});
      expect(fake.submitted).toHaveLength(1);
      expect(sentText(fake.submitted[0])).toBe(message.replace("Bcc: hidden@example.org\r\n", ""));
      expect(fake.submitted[0]?.to).toEqual(["mary@example.net", "hidden@example.org"]);
    });
  });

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

  Scenario("Blind copies are removed, and nothing else changes", ({ Given, When, Then }) => {
    const before = `${FROM}To: mary@example.net\r\n`;
    const after = `${DATED}\r\nBcc: this body line stays\r\n`;
    let fake: Fake;
    let s: SubmitSession;
    let reply: string;

    Given("a person logged in to the submission session", async () => {
      fake = fakePorts();
      s = session(fake.ports);
      await logIn(s);
    });

    When("they send a message with blind copies", async () => {
      const blind = "Bcc: one@example.org\r\nBcc: two@example.org\r\n";
      reply = await send(s, `${before}${blind}${after}`, {
        to: ["mary@example.net", "one@example.org", "two@example.org"],
      });
    });

    Then(
      "the message handed on names no blind copy, and every other byte is as they sent it",
      () => {
        expect(reply).toBe("250 Ok\r\n");
        expect(sentText(fake.submitted[0])).toBe(`${before}${after}`);
      },
    );
  });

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
