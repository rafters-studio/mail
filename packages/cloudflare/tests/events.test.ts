import { describe, expect, test } from "vite-plus/test";
import { ZodError } from "zod";
import { fromCloudflare } from "../src/index.ts";
import {
  BOUNCED,
  COMPLAINED,
  DEFERRED,
  DELIVERED,
  FAILED,
  metadata,
  REJECTED,
} from "./documented-events.ts";

const smtp = (code: string, enhanced: string, text: string) => ({ code, enhanced, text });

describe("fromCloudflare", () => {
  test.each([
    [
      DELIVERED,
      "delivered",
      null,
      null,
      smtp("250", "2.0.0", "250 2.0.0 OK 1714820445 a1b2c3 - gsmtp"),
    ],
    [
      DEFERRED,
      "delayed",
      false,
      "temporary_failure: 451 4.2.0 Temporary mailbox error",
      smtp("451", "4.2.0", "451 4.2.0 Temporary mailbox error"),
    ],
    [
      BOUNCED,
      "bounced",
      true,
      "permanent_failure: 550 5.1.1 User unknown",
      smtp("550", "5.1.1", "550 5.1.1 User unknown"),
    ],
    [FAILED, "failed", null, "delivery_failed", null],
    [REJECTED, "failed", null, "recipient: suppressed", null],
    [COMPLAINED, "complained", null, "abuse", null],
  ] as const)("the documented $type maps exactly", (sample, kind, permanent, detail, delivery) => {
    expect(fromCloudflare(sample)).toEqual({
      provider: "cloudflare",
      eventId: sample.payload.eventId,
      kind,
      recipient: sample.payload.recipient,
      at: new Date(metadata.eventTimestamp),
      messageId: null,
      providerId: sample.payload.messageId,
      permanent,
      smtp: delivery,
      detail,
    });
  });

  test.each(["cf.email.sending.message.opened", "cf.email.sending.message.constructor"])(
    "the untracked type %s is null",
    (type) => {
      expect(fromCloudflare({ ...DELIVERED, type })).toBeNull();
    },
  );

  test("a tracked event with no payload throws a ZodError", () => {
    expect(() => fromCloudflare({ type: BOUNCED.type, metadata })).toThrow(ZodError);
  });
});
