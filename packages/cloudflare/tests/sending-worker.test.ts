import type { SendEvent } from "@rafters/mail/send";
import { describe, expect, test } from "vite-plus/test";
import { type D1Like, sendingWorker } from "../src/index.ts";
import { BOUNCED, DELIVERED } from "./documented-events.ts";
import { sendingDb } from "./sqlite.ts";

const EVENT: SendEvent = {
  provider: "resend",
  eventId: "x",
  kind: "delivered",
  recipient: "a@x.example",
  at: new Date("2026-06-01T02:48:57.132Z"),
  messageId: "m@x.example",
  providerId: "p1",
  permanent: null,
  smtp: null,
  detail: null,
};
const post = () => new Request("https://mail.example/webhooks/resend", { method: "POST" });

describe("sendingWorker", () => {
  test("a handler that throws makes fetch throw, so the provider retries", async () => {
    const worker = sendingWorker({
      resend: async () => {
        throw new Error("handler");
      },
    });
    await expect(worker.fetch(post(), { MAIL_DB: sendingDb().d1 })).rejects.toThrow("handler");
  });

  test("a database that throws makes fetch throw, so the provider retries", async () => {
    const broken: D1Like = {
      prepare: () => {
        throw new Error("port");
      },
    };
    const worker = sendingWorker({ resend: async () => [EVENT] });
    await expect(worker.fetch(post(), { MAIL_DB: broken })).rejects.toThrow("port");
  });

  test("a queue batch acks what it handled and retries only what failed", async () => {
    const db = sendingDb();
    const log: string[] = [];
    const message = (name: string, body: unknown) => ({
      body,
      ack: () => void log.push(`${name} ack`),
      retry: () => void log.push(`${name} retry`),
    });
    const messages = [
      message("good", DELIVERED),
      message("untracked", { type: "cf.email.sending.message.opened" }),
      message("malformed", { type: BOUNCED.type }),
      message("unrecorded", { ...DELIVERED, payload: { ...DELIVERED.payload, eventId: "down" } }),
    ];
    // D1 fails for the last event alone.
    const MAIL_DB: typeof db.d1 = {
      prepare: (sql) => ({
        bind: (...values) => {
          if (values.includes("down")) throw new Error("D1 is down");
          return db.d1.prepare(sql).bind(...values);
        },
      }),
    };
    await sendingWorker({}).queue({ messages }, { MAIL_DB });
    expect(log).toEqual(["good ack", "untracked ack", "malformed retry", "unrecorded retry"]);
    expect(db.rows("send_events")).toHaveLength(1);
  });
});
