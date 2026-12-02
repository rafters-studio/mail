// Sending on local workerd: the send log on D1, Resend's webhook over HTTP, and Cloudflare's events on a queue.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import type { Sent } from "@rafters/mail/send";
import { expect } from "vite-plus/test";
import { testMail } from "../../../core/tests/cases.ts";
import { jane, mary, sean } from "../../../core/tests/fixtures/people.ts";
import type { History } from "../../src/index.ts";
import { BOUNCED } from "../documented-events.ts";
import { type Fixture, route, startFixture } from "./harness.ts";

const MIGRATION = readFileSync(
  new URL("../../migrations/0002_sending.sql", import.meta.url),
  "utf8",
);
// The key wrangler gives the fixture as RESEND_WEBHOOK_SECRET.
const KEY = new TextEncoder().encode("the fixture's webhook key");
// Form 01a19d25, The way out of a held row: the statement an operator runs.
const RELEASE = `UPDATE sends SET state = 'refused', final = 0, stage = 'provider', code = NULL,
  text = 'released by hand', updated_at = ?
WHERE message_id = ? AND recipient = ?`;
const MARY = "mary@example.net";
const JANE = "j-brown@other.example";

type Answers = Record<string, "accepted" | "unknown">;
type Tried = { sent: Sent; handed: string[] };

const written = testMail().compose({ from: sean, to: [mary, jane], subject: "Hello" })({
  doc: [{ p: ["A message the sending Worker sends."] }],
});

const post = (worker: Fixture, path: string, body: unknown, headers: Record<string, string> = {}) =>
  worker.fetch(`http://fixture${path}`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers,
  });

/** The Worker sends the written message, its transport answering each recipient as `answers` says. */
async function send(worker: Fixture, answers: Answers): Promise<Tried> {
  const message = { ...written, bytes: Buffer.from(written.bytes).toString("latin1") };
  const answer = await post(worker, "/fixture/send", { written: message, answers });
  return (await answer.json()) as Tried;
}

/** What the send log holds for the written message. */
async function history(worker: Fixture): Promise<History> {
  const id = encodeURIComponent(written.messageId);
  return (await route(worker, `/fixture/history?id=${id}`)) as History;
}

/** Resend's webhook for one recipient of the written message, signed as Svix signs it. */
async function webhook(worker: Fixture, id: string, to: string, key = KEY): Promise<number> {
  const body = JSON.stringify({
    type: "email.delivered",
    created_at: "2026-11-22T23:41:12.126Z",
    data: {
      email_id: "56761188-7520-42d8-8898-ff6fc54ce618",
      message_id: `<${written.messageId}>`,
      to: [to],
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const hmac = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    hmac,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  const answer = await post(worker, "/webhooks/resend", body, {
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${Buffer.from(mac).toString("base64")}`,
  });
  return answer.status;
}

/** An event wait: asks the Worker how many queue messages it has handled until it says `count`; a hang is the runner's timeout to end. */
async function heard(worker: Fixture, count: number): Promise<void> {
  while ((await route(worker, "/fixture/heard")) !== count);
}

const feature = await loadFeature(new URL("./sending.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario, BeforeAllScenarios, AfterAllScenarios }) => {
  let worker: Fixture;

  BeforeAllScenarios(async () => {
    worker = await startFixture(new URL("./sending-wrangler.jsonc", import.meta.url));
  });
  AfterAllScenarios(async () => {
    await worker.dispose();
  });

  Scenario("A provider reports what happened to a sent message", ({ Given, When, Then }) => {
    let authentic: number[];
    let forged: number;

    Given("the sending Worker with the send log on D1, and a message it sent", async () => {
      await post(worker, "/fixture/reset", MIGRATION);
      await send(worker, { [MARY]: "accepted", [JANE]: "accepted" });
    });

    When(
      "Resend posts an authentic webhook for it, and Cloudflare's sending events for it arrive on the queue",
      async () => {
        // Each report arrives twice, as a provider redelivers it.
        authentic = [await webhook(worker, "msg_1", MARY), await webhook(worker, "msg_1", MARY)];
        const bounced = {
          ...BOUNCED,
          payload: { ...BOUNCED.payload, messageId: `cf-${JANE}`, recipient: JANE },
        };
        await post(worker, "/fixture/enqueue", bounced);
        await post(worker, "/fixture/enqueue", bounced);
        await heard(worker, 2);
        forged = await webhook(worker, "msg_2", JANE, new TextEncoder().encode("another key"));
      },
    );

    Then(
      "the send log holds what happened to each recipient, once, and a webhook that is not authentic is refused",
      async () => {
        expect(authentic).toEqual([200, 200]);
        expect(forged).toBe(401);
        const { outcomes, events } = await history(worker);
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
    let held: Tried;
    let again: Tried;

    Given("the send log holding a recipient as unknown", async () => {
      await post(worker, "/fixture/reset", MIGRATION);
      await send(worker, { [MARY]: "accepted", [JANE]: "unknown" });
      held = await send(worker, { [MARY]: "accepted", [JANE]: "accepted" });
    });

    When(
      "whoever runs mail runs the release statement for that recipient, and the message is sent again",
      async () => {
        const values = [new Date().toISOString(), written.messageId, JANE];
        await post(worker, "/fixture/run", { sql: RELEASE, values });
        again = await send(worker, { [MARY]: "accepted", [JANE]: "accepted" });
      },
    );

    Then("that recipient is reached", async () => {
      expect(held).toMatchObject({ handed: [], sent: { held: [MARY, JANE], outcomes: [] } });
      expect(again.handed).toEqual([JANE]);
      expect(again.sent).toMatchObject({
        held: [MARY],
        outcomes: [{ recipient: JANE, kind: "accepted" }],
      });
      const { outcomes } = await history(worker);
      expect(outcomes.map(({ recipient, kind }) => [recipient, kind])).toEqual([
        [JANE, "accepted"],
        [MARY, "accepted"],
      ]);
    });
  });
});
