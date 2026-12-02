// The sending Worker and the send log on node:sqlite: what a provider reports, the release statement, and a later bounce.
import {
  createSender,
  type Outcome,
  type SendEvent,
  type Sent,
  type Transport,
} from "@rafters/mail/send";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { testMail } from "../../core/tests/cases.ts";
import { jane, mary, sean } from "../../core/tests/fixtures/people.ts";
import { d1History, d1Sends, type History, sendingWorker } from "../src/index.ts";
import { clock } from "./clock.ts";
import { BOUNCED } from "./documented-events.ts";
import { MAILBOX, USER } from "./imap-world.ts";
import { sendingDb } from "./sqlite.ts";
import { input, submitWorld } from "./submit-world.ts";

const MARY = "mary@example.net";
const JANE = "j-brown@other.example";
// Form 01a19d25, The way out of a held row: the statement an operator runs.
const RELEASE = `UPDATE sends SET state = 'refused', final = 0, stage = 'provider', code = NULL,
  text = 'released by hand', updated_at = ?
WHERE message_id = ? AND recipient = ?`;

type Db = ReturnType<typeof sendingDb>;

const written = testMail().compose({ from: sean, to: [mary, jane], subject: "Hello" })({
  doc: [{ p: ["A message mail sends."] }],
});
const post = (signature: string) =>
  new Request("https://mail.example/webhooks/resend", {
    method: "POST",
    headers: { "svix-signature": signature },
  });

/** A transport answering each recipient as `answer` says, keeping who it was handed. */
function transportOf(answer: (recipient: string) => Outcome) {
  const handed: string[] = [];
  const transport: Transport = {
    name: "cloudflare",
    send: async ({ envelope }) => {
      handed.push(...envelope.to);
      return envelope.to.map(answer);
    },
  };
  return { transport, handed };
}
const accepted = (recipient: string): Outcome => ({
  recipient,
  kind: "accepted",
  providerId: `cf-${recipient}`,
  text: null,
});
/** The written message sent over the send log on this database. */
const send = (db: Db, { transport }: ReturnType<typeof transportOf>) =>
  createSender({ transport, sends: d1Sends(db.d1) })(written);

const feature = await loadFeature(new URL("./sending.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  AfterEachScenario(() => {
    clock.reset();
  });

  Scenario("A provider reports what happened to a sent message", ({ Given, When, Then }) => {
    let db: Db;
    let worker: ReturnType<typeof sendingWorker>;
    let answers: number[];
    const log: string[] = [];

    Given("the sending Worker with the send log on D1, and a message it sent", async () => {
      db = sendingDb();
      await send(db, transportOf(accepted));
      const delivered: SendEvent = {
        provider: "resend",
        eventId: "msg_1",
        kind: "delivered",
        recipient: MARY,
        at: new Date("2026-11-22T23:41:12.126Z"),
        messageId: written.messageId,
        providerId: "56761188-7520-42d8-8898-ff6fc54ce618",
        permanent: null,
        smtp: null,
        detail: null,
      };
      // The handler is the provider adapter's: its events for an authentic request, null for any other.
      worker = sendingWorker({
        resend: async (request) =>
          request.headers.get("svix-signature") === "authentic" ? [delivered] : null,
      });
    });

    When(
      "Resend posts an authentic webhook for it, and Cloudflare's sending events for it arrive on the queue",
      async () => {
        const env = { MAIL_DB: db.d1 };
        // Each report arrives twice, as a provider redelivers it.
        answers = [];
        for (const signature of ["authentic", "authentic", "forged"]) {
          answers.push((await worker.fetch(post(signature), env)).status);
        }
        const body = {
          ...BOUNCED,
          payload: { ...BOUNCED.payload, messageId: `cf-${JANE}`, recipient: JANE },
        };
        const message = (name: string) => ({
          body,
          ack: () => void log.push(`${name} ack`),
          retry: () => void log.push(`${name} retry`),
        });
        await worker.queue({ messages: [message("first"), message("again")] }, env);
      },
    );

    Then(
      "the send log holds what happened to each recipient, once, and a webhook that is not authentic is refused",
      async () => {
        expect(answers).toEqual([200, 200, 401]);
        expect(log).toEqual(["first ack", "again ack"]);
        const { outcomes, events }: History = await d1History(db.d1)(written.messageId);
        expect(outcomes.map(({ recipient, kind }) => [recipient, kind])).toEqual([
          [JANE, "accepted"],
          [MARY, "accepted"],
        ]);
        expect(events.map(({ provider, recipient, kind }) => [provider, recipient, kind])).toEqual([
          ["cloudflare", JANE, "bounced"],
          ["resend", MARY, "delivered"],
        ]);
      },
    );
  });

  Scenario("Whoever runs mail releases a held recipient", ({ Given, When, Then }) => {
    let db: Db;
    let held: Sent;
    let again: ReturnType<typeof transportOf>;
    let sent: Sent;

    Given("the send log holding a recipient as unknown", async () => {
      db = sendingDb();
      const lost = transportOf((recipient) =>
        recipient === JANE ? { recipient, kind: "unknown", detail: "lost" } : accepted(recipient),
      );
      await send(db, lost);
      held = await send(db, transportOf(accepted));
    });

    When(
      "whoever runs mail runs the release statement for that recipient, and the message is sent again",
      async () => {
        db.db.prepare(RELEASE).run("2026-11-02T13:00:00.000Z", written.messageId, JANE);
        again = transportOf(accepted);
        sent = await send(db, again);
      },
    );

    Then("that recipient is reached", async () => {
      expect(held).toMatchObject({ held: [MARY, JANE], outcomes: [] });
      expect(again.handed).toEqual([JANE]);
      expect(sent).toMatchObject({ held: [MARY], outcomes: [accepted(JANE)] });
      expect((await d1History(db.d1)(written.messageId)).outcomes).toMatchObject([
        { recipient: JANE, kind: "accepted" },
        { recipient: MARY, kind: "accepted" },
      ]);
    });
  });

  Scenario("A later bounce reaches the mailbox that sent the message", ({ Given, When, Then }) => {
    let world: ReturnType<typeof submitWorld>;

    Given(
      "a message a person sent, whose sending address has since moved to another mailbox",
      async () => {
        world = submitWorld();
        await world.ports().submit(input());
        world.db.exec("UPDATE addresses SET mailbox = 'mbx-other'");
      },
    );

    When("the provider reports it bounced", async () => {
      const bounce: SendEvent = {
        provider: "cloudflare",
        eventId: "e1",
        kind: "bounced",
        recipient: "a@x.example",
        at: new Date(),
        messageId: null,
        providerId: "cf-a@x.example",
        permanent: true,
        smtp: null,
        detail: "550 no such user",
      };
      const worker = sendingWorker({ resend: async () => [bounce] }, { now: () => clock.now() });
      await worker.fetch(post("authentic"), {
        MAIL_DB: world.env.MAIL_DB,
        MAIL_BLOBS: world.r2,
        IMAP_MAILBOX: world.env.IMAP_MAILBOX,
      });
    });

    Then("the notice arrives in the mailbox that sent it, never the address's new one", () => {
      expect(
        world.rows("SELECT mailbox, mail_from, rcpt_to FROM deliveries WHERE via = 'notice'"),
      ).toEqual([{ mailbox: MAILBOX, mail_from: null, rcpt_to: USER }]);
    });
  });
});
