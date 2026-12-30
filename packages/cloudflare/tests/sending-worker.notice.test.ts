// A later bounce, told to the mailbox that sent the message: the Worker over the submission world's
// real send log, directory and mailbox objects on node:sqlite.
import type { SendEvent } from "@rafters/mail/send";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { sendingWorker } from "../src/index.ts";
import { clock } from "./clock.ts";
import { BOUNCED, metadata } from "./documented-events.ts";
import { MAILBOX, USER } from "./imap-world.ts";
import { input, submitWorld } from "./submit-world.ts";

type World = ReturnType<typeof submitWorld>;

const BOUNCE: SendEvent = {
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
const NOTICE = [{ mailbox: MAILBOX, via: "notice" }];
const post = () => new Request("https://mail.example/webhooks/resend", { method: "POST" });
const notices = (w: World) => w.rows("SELECT mailbox, via FROM deliveries WHERE via = 'notice'");
/** The Worker's bindings, as the sending example binds them to the mailbox and blobs. */
const bound = (w: World) => ({
  MAIL_DB: w.env.MAIL_DB,
  MAIL_BLOBS: w.r2,
  IMAP_MAILBOX: w.env.IMAP_MAILBOX,
  BLOB_SECRET: "secret",
});
/** The Worker hears these events through its webhook. */
const hear = (
  env: Parameters<ReturnType<typeof sendingWorker>["fetch"]>[1],
  ...events: SendEvent[]
) => sendingWorker({ resend: async () => events }, { now: () => clock.now() }).fetch(post(), env);
/** A world in which the person has sent one message through submission. */
async function sent(over: Parameters<typeof input>[0] = {}): Promise<World> {
  const w = submitWorld();
  await w.ports().submit(input(over));
  w.pings.length = 0;
  return w;
}

afterEach(() => {
  clock.reset();
});

describe("a later bounce", () => {
  test("found by the provider's id on the queue, it tells the sending mailbox and pings it", async () => {
    const w = await sent();
    // The sending address has since moved; the notice still goes to the mailbox that sent.
    w.db.exec("UPDATE addresses SET mailbox = 'mbx-other'");
    const log: string[] = [];
    const body = {
      ...BOUNCED,
      payload: { ...BOUNCED.payload, messageId: "cf-a@x.example", recipient: "a@x.example" },
      metadata: { ...metadata, eventTimestamp: new Date().toISOString() },
    };
    const message = { body, ack: () => void log.push("ack"), retry: () => void log.push("retry") };
    await sendingWorker({}).queue({ messages: [message] }, bound(w));
    expect(log).toEqual(["ack"]);
    expect(notices(w)).toEqual(NOTICE);
    expect(w.pings).toEqual([`name:${MAILBOX}`]);
  });

  test("found by the visible id, with no detail to quote, it tells the sending mailbox", async () => {
    const w = await sent();
    // The same mailbox using its id again is still one person.
    await w.ports().submit(input({ holdKey: "h2@hold.invalid", to: ["b@x.example"] }));
    await hear(bound(w), {
      ...BOUNCE,
      messageId: "v1@rafters.studio",
      providerId: null,
      detail: null,
    });
    expect(notices(w)).toEqual(NOTICE);
  });

  test("mail not from an app, and an event that is no failure, tell nobody", async () => {
    const w = submitWorld();
    w.db
      .prepare(
        "INSERT INTO sends (message_id, recipient, mail_from, provider, state, provider_id, updated_at) VALUES ('app@x.example', 'a@x.example', ?, 'cloudflare', 'accepted', 'cf-other', ?)",
      )
      .run(USER, new Date().toISOString());
    const byProvider = { ...BOUNCE, providerId: "cf-other" };
    const byOwnId = { ...BOUNCE, eventId: "e2", providerId: null, messageId: "app@x.example" };
    await hear(bound(w), byProvider, byOwnId);
    await w.ports().submit(input());
    await hear(bound(w), { ...BOUNCE, eventId: "e3", kind: "delayed" });
    expect(notices(w)).toEqual([]);
  });

  test("a visible id two mailboxes used tells neither and says so; the provider's id still tells one", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await sent();
    await w
      .ports()
      .submit(input({ mailbox: "mbx-other", holdKey: "h2@hold.invalid", to: ["b@x.example"] }));
    await hear(bound(w), {
      ...BOUNCE,
      eventId: "e4",
      messageId: "v1@rafters.studio",
      providerId: null,
    });
    expect(notices(w)).toEqual([]);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    await hear(bound(w), { ...BOUNCE, eventId: "e5" });
    expect(notices(w)).toEqual(NOTICE);
  });

  test("a repeated event adds no second message", async () => {
    const w = await sent({ to: ["a@x.example", "b@x.example"] });
    w.swap.reach = () => ({});
    await hear(bound(w), BOUNCE);
    clock.advance(1000);
    await hear(bound(w), BOUNCE);
    expect(await w.uids(MAILBOX)).toBe(1);
  });

  test("each recipient of one event is told of", async () => {
    const w = await sent({ to: ["a@x.example", "b@x.example"] });
    w.swap.reach = () => ({});
    await hear(bound(w), BOUNCE, {
      ...BOUNCE,
      recipient: "b@x.example",
      providerId: "cf-b@x.example",
    });
    expect(await w.uids(MAILBOX)).toBe(2);
  });

  test("an event with no send throws within the hour, so it is retried, and is logged after", async () => {
    clock.set(BOUNCE.at.getTime());
    const w = submitWorld();
    const untraced = { ...BOUNCE, providerId: "cf-none" };
    const older = { ...untraced, eventId: "e2", at: new Date(BOUNCE.at.getTime() - 3_600_001) };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(hear(bound(w), untraced)).rejects.toThrow("no send");
    expect(logged).not.toHaveBeenCalled();
    expect((await hear(bound(w), older)).status).toBe(200);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  test("a notice that cannot be kept throws, so the event is retried", async () => {
    const w = await sent();
    const put = async () => {
      throw new Error("put");
    };
    await expect(
      hear({ ...bound(w), MAIL_BLOBS: { put, delete: w.r2.delete } }, BOUNCE),
    ).rejects.toThrow("put");
  });

  test("without MAIL_BLOBS or IMAP_MAILBOX the event is recorded and nobody is told", async () => {
    const w = await sent();
    const { MAIL_DB, MAIL_BLOBS, IMAP_MAILBOX } = bound(w);
    for (const env of [{ MAIL_DB }, { MAIL_DB, MAIL_BLOBS }, { MAIL_DB, IMAP_MAILBOX }]) {
      expect((await hear(env, BOUNCE)).status).toBe(200);
    }
    expect(w.rows("SELECT event_id FROM send_events")).toEqual([{ event_id: "e1" }]);
    expect(notices(w)).toEqual([]);
  });

  test("with no secret, an event that is no bounce is recorded, and a bounce fails", async () => {
    const w = await sent();
    const { MAIL_DB, MAIL_BLOBS, IMAP_MAILBOX } = bound(w);
    const unset = { MAIL_DB, MAIL_BLOBS, IMAP_MAILBOX };
    expect((await hear(unset, { ...BOUNCE, kind: "delayed" })).status).toBe(200);
    expect(w.rows("SELECT event_id FROM send_events")).toEqual([{ event_id: "e1" }]);
    await expect(hear(unset, { ...BOUNCE, eventId: "e2" })).rejects.toThrow("BLOB_SECRET");
    expect(notices(w)).toEqual([]);
  });
});
