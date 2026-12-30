// The send log on node:sqlite: an attempt that outlives the release statement.
import type { Outcome } from "@rafters/mail/send";
import { describe, expect, test } from "vite-plus/test";
import { d1Sends } from "../src/index.ts";
import { RELEASE, sendingDb } from "./sqlite.ts";

const ID = "m1@x.example";
const AT = new Date("2026-11-02T12:00:00Z");
const LATER = new Date("2026-11-02T13:00:00Z");
const recipient = "a@x.example";
const claimOf = (messageId: string, provider: string) => ({
  messageId,
  mailFrom: "me@x.example",
  provider,
  recipient,
  at: AT,
});
const accepted: Outcome = { recipient, kind: "accepted", providerId: null, text: "250 ok" };
const refused: Outcome = {
  recipient,
  kind: "refused",
  final: true,
  stage: "rcpt",
  code: 550,
  text: "no",
};

describe("d1Sends", () => {
  test("a settle that outlives a release changes nothing", async () => {
    const db = sendingDb();
    const { claim, settle } = d1Sends(db.d1);
    await claim(claimOf(ID, "resend"));
    // Another message to the same person, still without an answer.
    await claim(claimOf("m2@x.example", "resend"));
    db.db.prepare(RELEASE).run(LATER.toISOString(), ID, recipient);
    await claim(claimOf(ID, "cloudflare"));
    await settle(ID, accepted, LATER);
    await settle(ID, refused, LATER);
    expect(db.rows("sends")).toMatchObject([
      { message_id: ID, provider: "cloudflare", state: "accepted" },
      { message_id: "m2@x.example", provider: "resend", state: "unknown" },
    ]);
  });
});
