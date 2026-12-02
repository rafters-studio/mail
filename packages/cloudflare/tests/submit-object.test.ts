// The submission object and its ports (form 01a19de8): the rules its scenarios do not show, run
// in-process over the real send log and directory on node:sqlite, a fake state and fake sockets.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { binary } from "../../core/src/read/index.ts";
import { bindingTransport } from "../src/index.ts";
import { clock } from "./clock.ts";
import { fakeState, gate, MAILBOX, migration, UpgradeResponse, USER } from "./imap-world.ts";
import { BYTES, input, submitWorld, SubmitSession } from "./submit-world.ts";

// A 26 MB message takes seconds to decode, and each login derives a key.
vi.setConfig({ testTimeout: 60_000 });

const T = Date.parse("2026-11-02T12:00:00.000Z");
const SENT = `${MAILBOX}/Sent`;
const WINDOW = 900_000;
const MESSAGE = `From: ${USER}\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\n\r\nbody\r\n.\r\n`;

type World = ReturnType<typeof submitWorld>;

/** A row in `sends` as an earlier attempt left it. */
function seed(
  w: World,
  recipient: string,
  state: string,
  updatedAt: number,
  columns: { final?: number; stage?: string; text?: string; providerId?: string } = {},
) {
  w.db
    .prepare(
      "INSERT INTO sends (message_id, recipient, mail_from, provider, state, final, stage, text, provider_id, updated_at) VALUES (?, ?, ?, 'cloudflare', ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "h1@hold.invalid",
      recipient,
      USER,
      state,
      columns.final ?? null,
      columns.stage ?? null,
      columns.text ?? null,
      columns.providerId ?? null,
      new Date(updatedAt).toISOString(),
    );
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
  test("a send refused entirely keeps nothing but its link", async () => {
    const w = submitWorld();
    w.email.answer = () => ({ code: "E_RECIPIENT_SUPPRESSED", message: "no" });
    const [outcome] = await w.ports().submit(input());
    expect(outcome?.kind).toBe("refused");
    expect(w.blobs.size).toBe(0);
    expect(w.rows("SELECT * FROM deliveries")).toEqual([]);
    expect(w.rows("SELECT hold_key, mailbox FROM submissions")).toEqual([
      { hold_key: "h1@hold.invalid", mailbox: MAILBOX },
    ]);
    expect(w.pings).toEqual([]);
  });

  test.each([
    [
      "the blob",
      (w: World) => {
        w.r2.put = async () => {
          throw new Error("put");
        };
      },
    ],
    [
      "the row",
      (w: World) => {
        w.fails.sql = /INSERT INTO deliveries/;
      },
    ],
    [
      "the ping",
      (w: World) => {
        w.swap.reach = () => ({
          ping: async () => {
            throw new Error("ping");
          },
        });
      },
    ],
  ])("a failure keeping %s is logged and never changes the outcomes", async (_name, fail) => {
    const w = submitWorld();
    fail(w);
    const outcomes = await w.ports().submit(input());
    expect(outcomes.map((o) => o.kind)).toEqual(["accepted"]);
    expect(console.error).toHaveBeenCalledOnce();
    expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain("h1@hold.invalid");
  });

  test("held rows answer in envelope order, and a row outside this envelope is left out", async () => {
    clock.set(T);
    const w = submitWorld();
    const old = T - WINDOW - 1;
    seed(w, "z@x.example", "accepted", old);
    seed(w, "c@x.example", "unknown", old, { text: "code: lost" });
    seed(w, "b@x.example", "refused", old, { final: 1, stage: "provider", text: "suppressed" });
    seed(w, "a@x.example", "accepted", old, { providerId: "cf-a" });
    const to = ["a@x.example", "new@x.example", "b@x.example", "c@x.example"];
    const outcomes = await w.ports().submit(input({ to }));
    expect(outcomes.map((o) => [o.recipient, o.kind])).toEqual([
      ["a@x.example", "accepted"],
      ["new@x.example", "accepted"],
      ["b@x.example", "refused"],
      ["c@x.example", "unknown"],
    ]);
    expect(w.handed.map((m) => m.to)).toEqual(["new@x.example"]);
  });

  test("an unknown row younger than 900 seconds says still sending, and keeps nothing", async () => {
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
    await alone.ports().submit(input({ to: ["young@x.example"] }));
    expect(alone.rows("SELECT * FROM deliveries")).toEqual([]);
  });

  test("a notice is a delivery to the sender's own INBOX, with no send", async () => {
    const w = submitWorld();
    const notice = new TextEncoder().encode(
      "Message-ID: <n@rafters.studio>\r\n\r\nnot delivered\r\n",
    );
    await w.ports().notify(MAILBOX, notice, USER);
    expect(w.rows("SELECT mailbox, via FROM deliveries")).toEqual([
      { mailbox: MAILBOX, via: "notice" },
    ]);
    expect(w.pings).toEqual([`name:${MAILBOX}`]);
    expect(w.handed).toEqual([]);
  });

  test("the Sent migration run twice adds each row once, and a mailbox made after it gets its Sent on a send", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(migration("0001_receiving.sql"));
    db.exec("INSERT INTO mailboxes (id) VALUES ('a'), ('b');");
    const statement = /^INSERT[^;]+;/m.exec(migration("0004_sent.sql"))?.[0] ?? "";
    db.exec(statement);
    db.exec(statement);
    const ids = db.prepare("SELECT id FROM mailboxes ORDER BY id").all();
    expect(ids.map((row) => row["id"])).toEqual(["a", "a/Sent", "b", "b/Sent"]);

    const w = submitWorld();
    expect(w.rows(`SELECT id FROM mailboxes WHERE id = '${SENT}'`)).toEqual([]);
    await w.ports().submit(input());
    expect(w.rows(`SELECT id FROM mailboxes WHERE id = '${SENT}'`)).toEqual([{ id: SENT }]);
    expect(w.blobs.get("sha256/k1")).toEqual(BYTES);
  });

  test("mayUse follows the directory's own row, tagged then untagged, and no fallback", async () => {
    const w = submitWorld();
    w.db
      .exec(`INSERT INTO addresses (local, domain, mailbox) VALUES ('sean+tag', 'rafters.studio', '${MAILBOX}');
INSERT INTO addresses (local, domain, mailbox) VALUES ('sean+theirs', 'rafters.studio', 'mbx-other');
INSERT INTO addresses (local, domain, mailbox, enabled) VALUES ('off', 'rafters.studio', '${MAILBOX}', 0);`);
    const { mayUse } = w.ports();
    expect(await mayUse(MAILBOX, "Se.an@rafters.studio")).toBe(true);
    expect(await mayUse(MAILBOX, "sean+tag@rafters.studio")).toBe(true);
    expect(await mayUse(MAILBOX, "sean+theirs@rafters.studio")).toBe(false);
    expect(await mayUse(MAILBOX, "off@rafters.studio")).toBe(false);
    expect(await mayUse(MAILBOX, "ceo@rafters.studio")).toBe(false);
    expect(await mayUse(MAILBOX, "no-domain")).toBe(false);
  });
});

test("the binding decodes 26 MB to one flat string, without one element per byte", async () => {
  const bytes = new Uint8Array(26 * 1000 * 1000).fill(0x61);
  bytes.set([0x0d, 0x0a], bytes.length - 2);
  let raw = "";
  const transport = bindingTransport({ send: async () => undefined }, (from, to, given) => {
    raw = given;
    return { from, to };
  });
  const from = vi.spyOn(Array, "from");
  await transport.send({ bytes, envelope: { from: "me@x.example", to: ["a@x.example"] } });
  expect(from.mock.calls.filter(([items]) => items === bytes)).toEqual([]);
  expect(raw === Buffer.from(bytes).toString("latin1")).toBe(true);
});

describe("the object", () => {
  test("it greets with the name in env, then and after an eviction", async () => {
    const client = await submitWorld().connect();
    expect(client.response.status).toBe(101);
    expect(client.text()).toBe("220 smtp.example ESMTP\r\n");
    client.evict();
    await client.frame("HELO me\r\n");
    expect(client.text()).toBe("220 smtp.example ESMTP\r\n250 smtp.example\r\n");
  });

  test("without a client address it answers 400, and without a name it throws", async () => {
    const w = submitWorld();
    const object = (name: string) =>
      new SubmitSession(fakeState({ hex: "alone" }).ctx, { ...w.env, SUBMIT_HOSTNAME: name });
    const request = (headers: Record<string, string>) =>
      new Request("https://mail.example/submit", { headers });
    expect((await object("smtp.example").fetch(request({}))).status).toBe(400);
    await expect(object("").fetch(request({ "X-Client-Address": "192.0.2.1" }))).rejects.toThrow();
  });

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

  test("a timer is held only while a message is on its way in, and an eviction in spite of it loses the message", async () => {
    const started = vi.spyOn(globalThis, "setInterval");
    const ended = vi.spyOn(globalThis, "clearInterval");
    const w = submitWorld();
    const client = await w.inData();
    expect(started).toHaveBeenCalledOnce();
    expect(started.mock.calls[0]?.[1]).toBe(5_000);
    await client.frame(`From: ${USER}\r\n`);
    started.mock.calls[0]?.[0]();
    expect(started).toHaveBeenCalledOnce();
    expect(ended).not.toHaveBeenCalled();
    await client.frame(MESSAGE.slice(`From: ${USER}\r\n`.length));
    expect(w.handed).toHaveLength(1);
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
  const ended = (client: { own: string[] }) => expect(client.own).toContain("deleteAll");

  test("QUIT answers 221, closes and deletes what was stored", async () => {
    const quit = await submitWorld().connect();
    await quit.frame("QUIT\r\n");
    expect(quit.text().endsWith("221 Bye\r\n")).toBe(true);
    expect(quit.server.closes).toEqual([1000]);
    ended(quit);
  });

  test.each(["webSocketClose", "webSocketError"] as const)(
    "%s ends it, and its alarm then does nothing",
    async (leave) => {
      const gone = await submitWorld().connect();
      await gone.conn.object[leave](gone.server.socket);
      expect(gone.server.closes).toEqual([undefined]);
      ended(gone);
      await gone.conn.object.alarm();
      expect(gone.server.closes).toEqual([undefined]);
    },
  );

  test("a store that refuses closes with 1011, and still deletes", async () => {
    const failing = await submitWorld().loggedIn();
    failing.state.mem.hook.refuse = () => true;
    await failing.frame(`MAIL FROM:<${USER}>\r\n`);
    expect(failing.server.closes).toEqual([1011]);
    ended(failing);
  });

  test("a login never made closes at 60 seconds with no reply, however much was said", async () => {
    clock.set(T);
    const never = await submitWorld().connect();
    await never.frame("NOOP\r\n");
    expect(never.state.alarm.at).toBe(T + 60_000);
    clock.set(T + 59_999);
    await never.fire();
    expect(never.server.closes).toEqual([]);
    clock.set(T + 60_000);
    await never.fire();
    expect(never.text()).not.toContain("421");
    expect(never.server.closes).toEqual([1000]);
    ended(never);
  });

  test("the hundred and first frame before a login closes", async () => {
    const talking = await submitWorld().connect();
    for (let i = 0; i < 100; i++) await talking.frame("NOOP\r\n");
    expect(talking.server.closes).toEqual([]);
    await talking.frame("NOOP\r\n");
    expect(talking.server.closes).toEqual([1000]);
    ended(talking);
  });

  test("an idle close forgets the session and clears its alarm", async () => {
    clock.set(T);
    const idle = await submitWorld().loggedIn();
    expect(idle.state.alarm.at).toBe(T + 300_000);
    clock.set(T + 300_000);
    await idle.fire();
    expect(idle.server.closes).toEqual([1000]);
    expect(idle.state.alarm.at).toBeNull();
    ended(idle);
  });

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
