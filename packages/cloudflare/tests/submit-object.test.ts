// The submission object and its ports (form 01a19de8): the rules its scenarios do not show, run
// in-process over the real send log and directory on node:sqlite, a fake state and fake sockets.
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { binary } from "../../core/src/read/index.ts";
import { holdHash } from "../src/keys.ts";
import { clock } from "./clock.ts";
import { gate, MAILBOX, UpgradeResponse, USER } from "./imap-world.ts";
import { BYTES, input, submitWorld } from "./submit-world.ts";

const T = Date.parse("2026-11-02T12:00:00.000Z");
const WINDOW = 900_000;
const MESSAGE = `From: ${USER}\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\n\r\nbody\r\n.\r\n`;

type World = ReturnType<typeof submitWorld>;

/** A row in `sends` as an earlier attempt left it. */
function seed(
  w: World,
  recipient: string,
  state: string,
  updatedAt: number,
  holdKey = "h1@hold.invalid",
) {
  w.db
    .prepare(
      "INSERT INTO sends (message_id, recipient, mail_from, provider, state, updated_at) VALUES (?, ?, ?, 'cloudflare', ?, ?)",
    )
    .run(holdKey, recipient, USER, state, new Date(updatedAt).toISOString());
}

beforeEach(() => {
  vi.stubGlobal("Response", UpgradeResponse);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  clock.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ports.submit", () => {
  test("the hold hash handed to the session is the keyed one", async () => {
    const given = await submitWorld().ports().holdHash(MAILBOX, BYTES);
    expect(given).toBe(await holdHash("secret", MAILBOX, BYTES));
  });

  test("an unknown row younger than 900 seconds says still sending and keeps nothing, and an older one is unknown and kept", async () => {
    clock.set(T);
    const w = submitWorld();
    seed(w, "young@x.example", "unknown", T - WINDOW + 1);
    seed(w, "old@x.example", "unknown", T - WINDOW);
    const [young, old] = await w
      .ports()
      .submit(input({ to: ["young@x.example", "old@x.example"] }));
    expect(young).toEqual({
      recipient: "young@x.example",
      kind: "refused",
      final: false,
      stage: "provider",
      code: null,
      text: "still sending",
    });
    expect(old).toEqual({
      recipient: "old@x.example",
      kind: "unknown",
      detail: "no answer recorded",
    });
    expect(w.handed).toEqual([]);

    const alone = submitWorld();
    seed(alone, "young@x.example", "unknown", T);
    // The same bytes in another envelope, and another message to the same person: neither answers for this.
    seed(alone, "elsewhere@x.example", "accepted", T);
    seed(alone, "young@x.example", "accepted", T, "h0@hold.invalid");
    await alone.ports().submit(input({ to: ["young@x.example"] }));
    expect(alone.rows("SELECT * FROM deliveries")).toEqual([]);
    clock.advance(WINDOW);
    await alone.ports().submit(input({ to: ["young@x.example"] }));
    expect(alone.rows("SELECT mailbox FROM deliveries")).toEqual([{ mailbox: `${MAILBOX}/Sent` }]);
  });

  test("mayUse follows the directory's own row, tagged then untagged, and no fallback", async () => {
    const w = submitWorld();
    w.db
      .exec(`INSERT INTO addresses (local, domain, mailbox) VALUES ('sean+tag', 'rafters.studio', '${MAILBOX}');
INSERT INTO addresses (local, domain, mailbox) VALUES ('sean+theirs', 'rafters.studio', 'mbx-other');
INSERT INTO addresses (local, domain, mailbox, enabled) VALUES ('off', 'rafters.studio', '${MAILBOX}', 0);
INSERT INTO domains (name, postmaster) VALUES ('elsewhere.example', 'mbx-other');
INSERT INTO addresses (local, domain, mailbox) VALUES ('sean', 'elsewhere.example', 'mbx-other');`);
    const { mayUse } = w.ports();
    expect(await mayUse(MAILBOX, "Se.an@rafters.studio")).toBe(true);
    expect(await mayUse(MAILBOX, "sean+tag@rafters.studio")).toBe(true);
    expect(await mayUse(MAILBOX, "sean+theirs@rafters.studio")).toBe(false);
    expect(await mayUse(MAILBOX, "sean@elsewhere.example")).toBe(false);
    expect(await mayUse(MAILBOX, "off@rafters.studio")).toBe(false);
    expect(await mayUse(MAILBOX, "ceo@rafters.studio")).toBe(false);
    expect(await mayUse(MAILBOX, "no-domain")).toBe(false);
    w.fails.sql = /FROM addresses/;
    await expect(mayUse(MAILBOX, USER)).rejects.toThrow("D1 failed");
  });
});

describe("the object", () => {
  test("354 goes out after data is saved", async () => {
    const client = await submitWorld().loggedIn();
    await client.frame(`MAIL FROM:<${USER}>\r\nRCPT TO:<a@x.example>\r\n`);
    client.own.length = 0;
    await client.frame("DATA\r\n");
    expect(client.own.at(0)).toBe("write");
    expect(client.own.filter((step) => step === "send")).toEqual([client.own.at(-1)]);
    const [saved] = client.state.mem.sql.exec("SELECT v FROM state WHERE k = 'snapshot'");
    expect(String(saved?.["v"])).toContain('"name":"data"');
  });

  test("the timer held for a message ends with it, and an eviction in spite of it loses the message", async () => {
    const started = vi.spyOn(globalThis, "setInterval");
    const ended = vi.spyOn(globalThis, "clearInterval");
    const client = await submitWorld().inData();
    expect(started.mock.calls.map(([, ms]) => ms)).toEqual([5_000]);
    expect(ended).not.toHaveBeenCalled();
    await client.frame(MESSAGE);
    expect(ended).toHaveBeenCalledOnce();

    const lost = await submitWorld().inData();
    lost.evict();
    const at = lost.text().length;
    await lost.frame(`MAIL FROM:<${USER}>\r\n`);
    expect(lost.text(at)).toBe("421 Connection lost\r\n");
    expect(lost.server.closes).toEqual([1000]);
  });

  test("nothing of a message reaches storage", async () => {
    const w = submitWorld();
    const client = await w.loggedIn();
    const writes: string[] = [];
    client.state.mem.hook.refuse = (sql, values) => {
      const text = values.map((value) => binary(new TextEncoder().encode(String(value))));
      writes.push(`${sql} ${text.join(" ")}`);
      return false;
    };
    await client.frame(`MAIL FROM:<${USER}>\r\nRCPT TO:<a@x.example>\r\nDATA\r\n`);
    await client.frame(MESSAGE.replace("body", "the-marker"));
    await client.frame("NOOP\r\n");
    expect(w.handed).toHaveLength(1);
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) expect(write).not.toContain("the-marker");
  });
});

describe("the ways a session ends", () => {
  test("a send finishing after the client went saves and sends nothing", async () => {
    const w = submitWorld();
    const late = await w.inData();
    const held = gate();
    const reached = gate();
    const { send } = w.env.EMAIL;
    w.env.EMAIL.send = async (message) => {
      reached.open();
      await held.promise;
      return send(message);
    };
    const finishing = late.frame(MESSAGE);
    // The event: the session has called the binding, and it writes the sends row before that call.
    await reached.promise;
    const before = late.text().length;
    await late.conn.object.webSocketClose(late.server.socket);
    late.own.length = 0;
    held.open();
    await finishing;
    expect(late.text(before)).toBe("");
    expect(late.own).toEqual([]);
  });
});
