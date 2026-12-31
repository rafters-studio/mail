// The sending Worker and the send log on node:sqlite: what a provider reports and the release statement.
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
import { BOUNCED } from "./documented-events.ts";
import { RELEASE, sendingDb } from "./sqlite.ts";

const MARY = "mary@example.net";
const JANE = "j-brown@other.example";

type Db = ReturnType<typeof sendingDb>;

const compose = testMail().compose({ from: sean, to: [mary, jane], subject: "Hello" });
const written = compose({ doc: [{ p: ["A message mail sends."] }] });
const other = compose({ doc: [{ p: ["Another to the same people."] }] });
const post = (signature: string, path = "resend") =>
  new Request(`https://mail.example/webhooks/${path}`, {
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
/** A message sent over the send log on this database. */
const send = (db: Db, { transport }: ReturnType<typeof transportOf>, message = written) =>
  createSender({ transport, sends: d1Sends(db.d1) })(message);

const feature = await loadFeature(new URL("./sending.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario }) => {
  Scenario("A provider reports what happened to a sent message", ({ Given, When, Then }) => {
    let db: Db;
    let worker: ReturnType<typeof sendingWorker>;
    let answers: number[];
    const log: string[] = [];

    Given(
      "the sending Worker with the send log on D1, and two messages it sent to the same people",
      async () => {
        db = sendingDb();
        await send(db, transportOf(accepted));
        await send(
          db,
          transportOf((recipient) => ({
            recipient,
            kind: "accepted",
            providerId: `other-${recipient}`,
            text: null,
          })),
          other,
        );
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
      },
    );

    When(
      "Resend posts an authentic webhook for the first, and Cloudflare's sending events for both arrive on the queue",
      async () => {
        const env = { MAIL_DB: db.d1 };
        // Each report arrives twice, as a provider redelivers it.
        answers = [];
        for (const signature of ["authentic", "authentic", "forged"]) {
          answers.push((await worker.fetch(post(signature), env)).status);
        }
        answers.push((await worker.fetch(post("authentic", "resent"), env)).status);
        const message = (name: string, messageId = `cf-${JANE}`, eventId = "e1") => ({
          body: {
            ...BOUNCED,
            payload: { ...BOUNCED.payload, eventId, messageId, recipient: JANE },
          },
          ack: () => void log.push(`${name} ack`),
          retry: () => void log.push(`${name} retry`),
        });
        const messages = [
          message("first"),
          message("again"),
          message("other", `other-${JANE}`, "e2"),
        ];
        await worker.queue({ messages }, env);
      },
    );

    Then(
      "the send log holds what happened to each recipient of the first, once, and a webhook that is not authentic, or comes to a path nobody registered, is refused",
      async () => {
        expect(answers).toEqual([200, 200, 401, 404]);
        expect(log).toEqual(["first ack", "again ack", "other ack"]);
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
});
