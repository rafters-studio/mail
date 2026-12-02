// Resend's documented webhook examples (resend.com/docs/dashboard/webhooks/event-types), and Svix's signature.
import { describe, expect, test } from "vite-plus/test";
import { ZodError } from "zod";
import { fromResend, verifyWebhook } from "../src/index.ts";

const KEY = new TextEncoder().encode("the webhook's secret key");
const SECRET = `whsec_${btoa(String.fromCharCode(...KEY))}`;
const NOW = new Date("2026-11-02T12:00:00Z");
const TIMESTAMP = String(NOW.getTime() / 1000);
const BODY = '{"type":"email.delivered"}';

/** The svix-signature entry Svix would send for this id, timestamp and body. */
async function sign(id: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", KEY, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

const GOOD = await sign("msg_1", TIMESTAMP, BODY);
const STALE = String(NOW.getTime() / 1000 - 301);
const STALE_SIGNED = await sign("msg_1", STALE, BODY);
const input = (signature: string | null) => ({
  secret: SECRET,
  id: "msg_1",
  timestamp: TIMESTAMP,
  signature,
  body: BODY,
  now: NOW,
});

describe("verifyWebhook", () => {
  test("a good signature passes, alone or later in the list", async () => {
    expect(await verifyWebhook(input(GOOD))).toBe(true);
    expect(await verifyWebhook(input(`v1,AAAA ${GOOD}`))).toBe(true);
  });

  test.each([
    ["a changed body", { ...input(GOOD), body: `${BODY} ` }],
    ["a timestamp 301 seconds old", { ...input(STALE_SIGNED), timestamp: STALE }],
    ["a timestamp that is not digits", { ...input(GOOD), timestamp: "12a" }],
    ["no id", { ...input(GOOD), id: null }],
    ["no timestamp", { ...input(GOOD), timestamp: null }],
    ["no signature", input(null)],
    ["only a v2 entry", input(GOOD.replace("v1,", "v2,"))],
    ["base64 that does not decode", input("v1,not base64!")],
  ])("%s is false", async (_what, given) => {
    expect(await verifyWebhook(given)).toBe(false);
  });

  test.each(["whsec_", "whsec_not base64!", "no prefix"])(
    "the malformed secret %j throws",
    async (secret) => {
      await expect(verifyWebhook({ ...input(GOOD), secret })).rejects.toThrow(
        "malformed webhook secret",
      );
    },
  );
});

const data = {
  broadcast_id: "8b146471-e88e-4322-86af-016cd36fd216",
  created_at: "2026-11-22T23:41:11.894Z",
  email_id: "56761188-7520-42d8-8898-ff6fc54ce618",
  message_id: "<111-222-333@email.example.com>",
  from: "Acme <onboarding@resend.dev>",
  to: ["delivered@resend.dev"],
  subject: "Sending this example",
  template_id: "43f68331-0622-4e15-8202-246a0388854b",
  tags: { category: "confirm_email" },
};
const CREATED = "2026-11-22T23:41:12.126Z";
const BOUNCE_MESSAGE =
  "The recipient's email address is on the suppression list because it has a recent history of producing hard bounces.";
const SUPPRESSED_MESSAGE =
  "Resend has suppressed sending to this address because it is on the account-level suppression list. This does not count toward your bounce rate metric";
const bounced = {
  type: "email.bounced",
  created_at: CREATED,
  data: { ...data, bounce: { message: BOUNCE_MESSAGE, subType: "Suppressed", type: "Permanent" } },
};
const failed = {
  type: "email.failed",
  created_at: CREATED,
  data: { ...data, failed: { reason: "reached_daily_quota" } },
};
const suppressed = {
  type: "email.suppressed",
  created_at: CREATED,
  data: { ...data, suppressed: { message: SUPPRESSED_MESSAGE, type: "OnAccountSuppressionList" } },
};

describe("fromResend", () => {
  test("the documented bounce maps exactly", () => {
    expect(fromResend("msg_1", bounced)).toEqual([
      {
        provider: "resend",
        eventId: "msg_1",
        kind: "bounced",
        recipient: "delivered@resend.dev",
        at: new Date(CREATED),
        messageId: "111-222-333@email.example.com",
        providerId: "56761188-7520-42d8-8898-ff6fc54ce618",
        permanent: true,
        smtp: null,
        detail: `Suppressed: ${BOUNCE_MESSAGE}`,
      },
    ]);
  });

  test("a bounce that is not permanent joins its diagnostics", () => {
    const bounce = {
      type: "Transient",
      subType: "General",
      message: "soft",
      diagnosticCode: ["smtp; 550 no", "x-unix; 2"],
    };
    expect(fromResend("msg_1", { ...bounced, data: { ...data, bounce } })[0]).toMatchObject({
      permanent: false,
      detail: "General: soft (smtp; 550 no; x-unix; 2)",
    });
  });

  test("the documented failed and suppressed events are failed, each with its reason", () => {
    expect(fromResend("msg_1", failed)[0]).toMatchObject({
      kind: "failed",
      permanent: null,
      detail: "reached_daily_quota",
    });
    expect(fromResend("msg_1", suppressed)[0]).toMatchObject({
      kind: "failed",
      detail: `OnAccountSuppressionList: ${SUPPRESSED_MESSAGE}`,
    });
  });

  test.each([
    ["email.delivered", "delivered"],
    ["email.delivery_delayed", "delayed"],
    ["email.complained", "complained"],
  ])("%s is %s, with no detail and no Message-ID when none is given", (type, kind) => {
    const { message_id: _none, ...noMessageId } = data;
    expect(fromResend("msg_1", { type, created_at: CREATED, data: noMessageId })[0]).toMatchObject({
      kind,
      detail: null,
      messageId: null,
      permanent: null,
    });
  });

  test.each([
    { created_at: CREATED, data, type: "email.opened" },
    { created_at: CREATED, data, type: "email.sent" },
    { type: "contact.created", data: { id: "c1" } },
    { created_at: CREATED, data, type: "constructor" },
  ])("the untracked type $type gives nothing", (body) => {
    expect(fromResend("msg_1", body)).toEqual([]);
  });

  test("a tracked event with no recipients throws a ZodError", () => {
    const { to: _none, ...noTo } = bounced.data;
    expect(() => fromResend("msg_1", { ...bounced, data: noTo })).toThrow(ZodError);
  });

  test("one event per listed recipient, each under the svix-id", () => {
    const two = { ...failed, data: { ...failed.data, to: ["a@example.net", "b@example.net"] } };
    expect(fromResend("x", two).map(({ recipient, eventId }) => [recipient, eventId])).toEqual([
      ["a@example.net", "x"],
      ["b@example.net", "x"],
    ]);
  });
});
