// Sending, as a developer uses it: a written message through smtpTransport to a real SMTP server,
// and createSender over a send log.
import { once } from "node:events";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { SMTPServer } from "smtp-server";
import { expect } from "vite-plus/test";
import type { Written } from "../src/message/index.ts";
import {
  createSender,
  smtpTransport,
  type Outcome,
  type Outgoing,
  type Sender,
  type Sent,
  type Transport,
} from "../src/send/index.ts";
import { testMail } from "./cases.ts";
import { jane, john, mary, sean } from "./fixtures/people.ts";
import { dial, FROM, memorySends, MESSAGE, octets, SETTINGS, writtenOf } from "./send/script.ts";

const A = "a@example.net";
const B = "b@example.org";
const REFUSED = "jdoe@machine.example";

/** smtp-server on 127.0.0.1, storing what it takes and refusing one recipient for good. */
async function realServer(refused: string) {
  const stored: Buffer[] = [];
  const server = new SMTPServer({
    authMethods: ["PLAIN"],
    allowInsecureAuth: true,
    disabledCommands: ["STARTTLS"],
    logger: false,
    onAuth: (auth, _session, done) => done(null, { user: auth.username }),
    onRcptTo: (address, _session, done) =>
      done(
        address.address === refused
          ? Object.assign(new Error("no such user"), { responseCode: 550 })
          : undefined,
      ),
    onData: (stream, _session, done) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        stored.push(Buffer.concat(chunks));
        done();
      });
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server.server, "listening");
  const address = server.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    port: address.port,
    stored,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** A transport answering each recipient as `answer` says, recording every envelope it was given. */
function recordingTransport(answer: (recipient: string) => Outcome) {
  const seen: Outgoing["envelope"][] = [];
  const transport: Transport = {
    name: "fake",
    send: async ({ envelope }) => {
      seen.push(envelope);
      return envelope.to.map(answer);
    },
  };
  return { transport, seen };
}

const accepted = (recipient: string): Outcome => ({
  recipient,
  kind: "accepted",
  providerId: null,
  text: null,
});

const feature = await loadFeature(new URL("./send.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario }) => {
  Scenario(
    "A developer sends a written message and learns what happened to each recipient",
    ({ Given, When, Then }) => {
      let server: Awaited<ReturnType<typeof realServer>>;
      let send: Sender;
      let written: Written;
      let sent: Sent;

      Given("a real SMTP server, and smtpTransport opening a connection to it", async () => {
        server = await realServer(REFUSED);
        const transport = smtpTransport({
          name: "local",
          open: () => dial(server.port),
          ...SETTINGS,
        });
        send = createSender({ transport, sends: memorySends() });
      });

      When(
        "the developer sends a written message to three recipients, one of whom the server refuses",
        async () => {
          written = testMail().compose({ from: sean, to: [mary, john, jane], subject: "Dots" })({
            doc: [{ p: [".a line led by a period"] }],
          });
          sent = await send(written);
          await server.close();
        },
      );

      Then(
        "the server holds the message byte for byte, and the developer gets one outcome for each recipient",
        () => {
          expect(written.envelope.to).toHaveLength(3);
          expect(server.stored.map((bytes) => bytes.toString("latin1"))).toEqual([
            Buffer.from(written.bytes).toString("latin1"),
          ]);
          expect(sent.outcomes.map((outcome) => outcome.recipient)).toEqual(written.envelope.to);
          expect(sent.outcomes.map((outcome) => outcome.kind)).toEqual([
            "accepted",
            "refused",
            "accepted",
          ]);
          expect(sent.outcomes[1]).toMatchObject({
            recipient: REFUSED,
            stage: "rcpt",
            code: 550,
            final: true,
          });
        },
      );
    },
  );

  Scenario("Sending again reaches only the recipients not yet reached", ({ Given, When, Then }) => {
    let sends: ReturnType<typeof memorySends>;
    let written: Written;
    let first: ReturnType<typeof recordingTransport>;
    let again: ReturnType<typeof recordingTransport>;
    let sent: Sent;

    Given(
      "createSender over a send log, and a message sent once with one recipient refused for now and one accepted",
      async () => {
        sends = memorySends();
        written = writtenOf(octets(MESSAGE), FROM, [A, B]);
        first = recordingTransport((recipient) =>
          recipient === A
            ? { recipient, kind: "refused", final: false, stage: "rcpt", code: 451, text: "later" }
            : accepted(recipient),
        );
        await createSender({ transport: first.transport, sends })(written);
      },
    );

    When("the developer sends the same message again", async () => {
      again = recordingTransport(accepted);
      sent = await createSender({ transport: again.transport, sends })(written);
    });

    Then("only the recipient not yet reached is sent to, and nobody is sent to twice", () => {
      expect(first.seen).toEqual([{ from: FROM, to: [A, B] }]);
      expect(again.seen).toEqual([{ from: FROM, to: [A] }]);
      expect(sent.held).toEqual([B]);
      expect(sent.outcomes).toEqual([accepted(A)]);
      expect([...sends.rows]).toEqual([
        [A, { state: "accepted" }],
        [B, { state: "accepted" }],
      ]);
    });
  });
});
