// The send log on node:sqlite: claim, settle, the release statement and the history.
import type { Outcome, SendEvent } from "@rafters/mail/send";
import { describe, expect, test } from "vite-plus/test";
import { d1Events, d1History, d1Sends } from "../src/index.ts";
import { sendingDb } from "./sqlite.ts";

const ID = "m1@x.example";
const AT = new Date("2026-11-02T12:00:00Z");
const LATER = new Date("2026-11-02T13:00:00Z");
const claimOf = (recipient: string, provider = "resend") => ({
  messageId: ID,
  mailFrom: "me@x.example",
  provider,
  recipient,
  at: AT,
});
const accepted = (recipient: string, providerId: string | null = null): Outcome => ({
  recipient,
  kind: "accepted",
  providerId,
  text: "250 ok",
});
const refused = (recipient: string, final: boolean): Outcome => ({
  recipient,
  kind: "refused",
  final,
  stage: "rcpt",
  code: final ? 550 : 451,
  text: "no",
});
// Form 01a19d25, The way out of a held row: the statement an operator runs.
const RELEASE = `UPDATE sends SET state = 'refused', final = 0, stage = 'provider', code = NULL,
  text = 'released by hand', updated_at = ?
WHERE message_id = ? AND recipient = ?`;

const event = (over: Partial<SendEvent>): SendEvent => ({
  provider: "resend",
  eventId: "e",
  kind: "delivered",
  recipient: "a@x.example",
  at: AT,
  messageId: null,
  providerId: null,
  permanent: null,
  smtp: null,
  detail: null,
  ...over,
});

/** A log holding one row accepted, one finally refused and one refused not final. */
async function settled() {
  const db = sendingDb();
  const { claim, settle } = d1Sends(db.d1);
  await claim(claimOf("accepted@x.example"));
  await settle(ID, accepted("accepted@x.example"), LATER);
  await claim(claimOf("final@x.example"));
  await settle(ID, refused("final@x.example", true), LATER);
  await claim(claimOf("again@x.example"));
  await settle(ID, refused("again@x.example", false), LATER);
  return db;
}

describe("d1Sends", () => {
  test("claim takes a new row and a row refused not final, and holds the others", async () => {
    const { claim } = d1Sends((await settled()).d1);
    expect(await claim(claimOf("new@x.example"))).toBe(true);
    expect(await claim(claimOf("new@x.example"))).toBe(false);
    expect(await claim(claimOf("accepted@x.example"))).toBe(false);
    expect(await claim(claimOf("final@x.example"))).toBe(false);
    expect(await claim(claimOf("again@x.example"))).toBe(true);
  });

  test("a second claim clears the earlier refusal and takes the new provider", async () => {
    const db = sendingDb();
    const { claim, settle } = d1Sends(db.d1);
    await claim(claimOf("a@x.example", "resend"));
    await settle(ID, refused("a@x.example", false), LATER);
    await claim(claimOf("a@x.example", "cloudflare"));
    expect(db.rows("sends")).toMatchObject([
      {
        provider: "cloudflare",
        state: "unknown",
        final: null,
        stage: null,
        code: null,
        text: null,
      },
    ]);
  });

  test("settle writes each kind, and unknown keeps the state and writes its detail", async () => {
    const db = sendingDb();
    const { claim, settle } = d1Sends(db.d1);
    for (const recipient of ["a@x.example", "b@x.example", "c@x.example"]) {
      await claim(claimOf(recipient));
    }
    await settle(ID, accepted("a@x.example", "p1"), LATER);
    await settle(ID, refused("b@x.example", true), LATER);
    await settle(ID, { recipient: "c@x.example", kind: "unknown", detail: "lost" }, LATER);
    const updated_at = LATER.toISOString();
    expect(db.rows("sends")).toMatchObject([
      {
        state: "accepted",
        final: null,
        stage: null,
        text: "250 ok",
        provider_id: "p1",
        updated_at,
      },
      { state: "refused", final: 1, stage: "rcpt", code: 550, text: "no", updated_at },
      { state: "unknown", final: null, stage: null, text: "lost", updated_at },
    ]);
  });

  test("a settle that outlives a release changes nothing", async () => {
    const db = sendingDb();
    const { claim, settle } = d1Sends(db.d1);
    await claim(claimOf("a@x.example"));
    db.db.prepare(RELEASE).run(LATER.toISOString(), ID, "a@x.example");
    await claim(claimOf("a@x.example"));
    await settle(ID, accepted("a@x.example"), LATER);
    await settle(ID, refused("a@x.example", true), LATER);
    expect(db.rows("sends")).toMatchObject([{ state: "accepted" }]);
  });

  test("the release statement frees an accepted row and a finally refused one", async () => {
    const db = await settled();
    for (const recipient of ["accepted@x.example", "final@x.example"]) {
      db.db.prepare(RELEASE).run(LATER.toISOString(), ID, recipient);
      expect(await d1Sends(db.d1).claim(claimOf(recipient))).toBe(true);
    }
  });

  test.each([
    ["a refused row with no final", null, "rcpt"],
    ["a refused row with no stage", 0, null],
    ["a stage outside the list", 0, "elsewhere"],
  ])("the migration refuses %s", (_what, final, stage) => {
    const { db } = sendingDb();
    expect(() =>
      db
        .prepare(
          "INSERT INTO sends (message_id, recipient, mail_from, provider, state, final, stage, updated_at) VALUES ('m', 'r', 'f', 'p', 'refused', ?, ?, 'now')",
        )
        .run(final, stage),
    ).toThrow(/CHECK/);
  });
});

describe("d1History", () => {
  test("a row claimed and never settled reads as no answer recorded", async () => {
    const db = sendingDb();
    await d1Sends(db.d1).claim(claimOf("a@x.example"));
    expect((await d1History(db.d1)(ID)).outcomes).toEqual([
      { recipient: "a@x.example", kind: "unknown", detail: "no answer recorded" },
    ]);
  });

  test("outcomes come by recipient, and an unknown row gives its detail", async () => {
    const db = await settled();
    const { claim, settle } = d1Sends(db.d1);
    await claim(claimOf("lost@x.example"));
    await settle(ID, { recipient: "lost@x.example", kind: "unknown", detail: "lost" }, LATER);
    expect((await d1History(db.d1)(ID)).outcomes).toEqual([
      { recipient: "accepted@x.example", kind: "accepted", providerId: null, text: "250 ok" },
      { ...refused("again@x.example", false) },
      { ...refused("final@x.example", true) },
      { recipient: "lost@x.example", kind: "unknown", detail: "lost" },
    ]);
  });

  test("events match by Message-ID or by the row's provider id, ordered by time", async () => {
    const db = sendingDb();
    const { claim, settle } = d1Sends(db.d1);
    await claim(claimOf("a@x.example"));
    await settle(ID, accepted("a@x.example", "p1"), LATER);
    const byProvider = event({
      eventId: "by-provider",
      providerId: "p1",
      kind: "bounced",
      permanent: true,
      smtp: { code: "550", enhanced: "5.1.1", text: "550 5.1.1 User unknown" },
      detail: "hard",
    });
    const byId = event({ eventId: "by-id", messageId: ID, at: LATER, permanent: false });
    const { record } = d1Events(db.d1);
    await record(byId);
    await record(byId);
    await record(byProvider);
    await record(event({ eventId: "other", messageId: "other@x.example", providerId: "p2" }));
    expect((await d1History(db.d1)(ID)).events).toEqual([byProvider, byId]);
  });

  test("an event row that fails its schema throws", async () => {
    const db = sendingDb();
    db.db
      .prepare(
        "INSERT INTO send_events (provider, event_id, recipient, kind, at, message_id) VALUES ('resend', 'e', 'a@x.example', 'delivered', 'not a date', ?)",
      )
      .run(ID);
    await expect(d1History(db.d1)(ID)).rejects.toThrow();
  });
});
