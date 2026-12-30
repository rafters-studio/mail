// The send log on node:sqlite: an attempt that outlives the release statement.
import type { Outcome } from "@rafters/mail/send";
import { describe, expect, test } from "vite-plus/test";
import { d1Sends } from "../src/index.ts";
import { RELEASE, sendingDb } from "./sqlite.ts";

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

describe("d1Sends", () => {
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
});
