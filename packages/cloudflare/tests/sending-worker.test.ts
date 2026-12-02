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
const post = (path = "/webhooks/resend", method = "POST") =>
  new Request(`https://mail.example${path}`, { method });

describe("sendingWorker", () => {
  test("its export has fetch and queue and no email, so Email Routing never lists it", () => {
    expect(Object.keys(sendingWorker({})).sort()).toEqual(["fetch", "queue"]);
  });

  test("a handler's events are each recorded, and the answer is 200", async () => {
    const db = sendingDb();
    const worker = sendingWorker({
      resend: async () => [EVENT, { ...EVENT, recipient: "b@x.example" }],
    });
    expect((await worker.fetch(post(), { MAIL_DB: db.d1 })).status).toBe(200);
    expect(db.rows("send_events").map((row) => row["recipient"])).toEqual([
      "a@x.example",
      "b@x.example",
    ]);
  });

  test("a handler answering null is 401, and nothing is recorded", async () => {
    const db = sendingDb();
    const worker = sendingWorker({ resend: async () => null });
    expect((await worker.fetch(post(), { MAIL_DB: db.d1 })).status).toBe(401);
    expect(db.rows("send_events")).toEqual([]);
  });

  test.each([
    ["a key not registered", post("/webhooks/other")],
    ["the key constructor", post("/webhooks/constructor")],
    ["a GET", post("/webhooks/resend", "GET")],
    ["another path", post("/resend")],
  ])("%s is 404", async (_what, request) => {
    const worker = sendingWorker({ resend: async () => [EVENT] });
    expect((await worker.fetch(request, { MAIL_DB: sendingDb().d1 })).status).toBe(404);
  });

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
    ];
    await sendingWorker({}).queue({ messages }, { MAIL_DB: db.d1 });
    expect(log).toEqual(["good ack", "untracked ack", "malformed retry"]);
    expect(db.rows("send_events")).toHaveLength(1);
  });
});
