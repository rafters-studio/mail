// A later bounce (RFC 5321 6.1, form 01a19de8): whom the Worker that hears tells, and when it tells
// nobody, run in-process over the real ports on node:sqlite.
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { SendEvent } from "../../core/src/send/index.ts";
import { sendingWorker } from "../src/index.ts";
import { clock } from "./clock.ts";
import { MAILBOX, USER } from "./imap-world.ts";
import { input, submitWorld } from "./submit-world.ts";

type World = ReturnType<typeof submitWorld>;

const T = Date.parse("2026-11-02T12:00:00.000Z");
const BOUNCE: SendEvent = {
  provider: "cloudflare",
  eventId: "e1",
  kind: "bounced",
  recipient: "a@x.example",
  at: new Date(T),
  messageId: null,
  providerId: "cf-a@x.example",
  permanent: true,
  smtp: null,
  detail: "550 no such user",
};
const TOLD = [{ mailbox: MAILBOX, via: "notice" }];
const notices = (w: World) => w.rows("SELECT mailbox, via FROM deliveries WHERE via = 'notice'");
/** The Worker hearing these events on its webhook, with the bindings the sending example gives it. */
const hear = (w: World, ...events: SendEvent[]) =>
  sendingWorker({ resend: async () => events }, { now: () => clock.now() }).fetch(
    new Request("https://mail.example/webhooks/resend", { method: "POST" }),
    bound(w),
  );
const bound = (w: World) => ({
  MAIL_DB: w.env.MAIL_DB,
  MAIL_BLOBS: w.r2,
  IMAP_MAILBOX: w.env.IMAP_MAILBOX,
});
/** A world whose user has sent one message to these recipients. */
async function sent(to = ["a@x.example"]): Promise<World> {
  const w = submitWorld();
  await w.ports().submit(input({ to }));
  return w;
}

beforeEach(() => {
  clock.set(T);
});
afterEach(() => {
  clock.reset();
  vi.restoreAllMocks();
});

describe("a later bounce", () => {
  test("found by the message's visible id, it tells the mailbox, even with no detail to quote", async () => {
    const w = await sent();
    // The same mailbox using its id again is still one person.
    await w.ports().submit(input({ holdKey: "h2@hold.invalid", to: ["b@x.example"] }));
    await hear(w, { ...BOUNCE, messageId: "v1@rafters.studio", providerId: null, detail: null });
    expect(notices(w)).toEqual(TOLD);
  });

  test("a visible id two mailboxes used tells neither and says so, and the provider's id still tells one", async () => {
    const w = await sent();
    await w
      .ports()
      .submit(input({ mailbox: "mbx-other", holdKey: "h2@hold.invalid", to: ["b@x.example"] }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await hear(w, { ...BOUNCE, messageId: "v1@rafters.studio", providerId: null });
    expect(notices(w)).toEqual([]);
    expect(logged).toHaveBeenCalledOnce();
    await hear(w, { ...BOUNCE, eventId: "e2" });
    expect(notices(w)).toEqual(TOLD);
  });

  test("mail not from an app, and an event that is no failure, tell nobody", async () => {
    const w = submitWorld();
    w.db
      .prepare(
        "INSERT INTO sends (message_id, recipient, mail_from, provider, state, provider_id, updated_at) VALUES ('app@x.example', 'a@x.example', ?, 'cloudflare', 'accepted', 'cf-other', ?)",
      )
      .run(USER, new Date(T).toISOString());
    await hear(
      w,
      { ...BOUNCE, providerId: "cf-other" },
      { ...BOUNCE, eventId: "e2", providerId: null, messageId: "app@x.example" },
    );
    await w.ports().submit(input());
    await hear(w, { ...BOUNCE, eventId: "e3", kind: "delayed" });
    expect(notices(w)).toEqual([]);
  });

  test("a repeated event adds no message, and each recipient of one event is told", async () => {
    const w = await sent(["a@x.example", "b@x.example"]);
    w.swap.reach = () => ({});
    await hear(w, BOUNCE);
    clock.advance(1000);
    await hear(w, BOUNCE);
    expect(await w.uids(MAILBOX)).toBe(1);

    const two = await sent(["a@x.example", "b@x.example"]);
    two.swap.reach = () => ({});
    await hear(two, BOUNCE, { ...BOUNCE, recipient: "b@x.example", providerId: "cf-b@x.example" });
    expect(await two.uids(MAILBOX)).toBe(2);
  });

  test("an event with no send is retried for an hour, then logged", async () => {
    const w = submitWorld();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const untraced = { ...BOUNCE, providerId: "cf-none" };
    clock.set(T + 3_599_999);
    await expect(hear(w, untraced)).rejects.toThrow("no send");
    expect(logged).not.toHaveBeenCalled();
    clock.set(T + 3_600_000);
    expect((await hear(w, { ...untraced, eventId: "e2" })).status).toBe(200);
    expect(logged).toHaveBeenCalledOnce();
  });

  test("a notice that fails throws, so the provider tries again", async () => {
    const w = await sent();
    w.r2.put = async () => {
      throw new Error("put");
    };
    await expect(hear(w, BOUNCE)).rejects.toThrow("put");
  });

  test.each([
    ["MAIL_BLOBS and IMAP_MAILBOX", (b: ReturnType<typeof bound>) => ({ MAIL_DB: b.MAIL_DB })],
    [
      "IMAP_MAILBOX",
      (b: ReturnType<typeof bound>) => ({ MAIL_DB: b.MAIL_DB, MAIL_BLOBS: b.MAIL_BLOBS }),
    ],
    [
      "MAIL_BLOBS",
      (b: ReturnType<typeof bound>) => ({ MAIL_DB: b.MAIL_DB, IMAP_MAILBOX: b.IMAP_MAILBOX }),
    ],
  ])("a Worker without %s records the event and tells nobody", async (_name, without) => {
    const w = await sent();
    const worker = sendingWorker({ resend: async () => [BOUNCE] });
    const request = new Request("https://mail.example/webhooks/resend", { method: "POST" });
    expect((await worker.fetch(request, without(bound(w)))).status).toBe(200);
    expect(w.rows("SELECT event_id FROM send_events")).toEqual([{ event_id: "e1" }]);
    expect(notices(w)).toEqual([]);
  });
});
