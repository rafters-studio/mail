// Revocation's logic (research 01a1a4c4): the rules of revoke, of a session ending and of telling that
// the scenarios in tests/workerd/revoke.feature do not show, on node:sqlite and in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { readState } from "../src/imap-objects.ts";
import { clock } from "./clock.ts";
import { expire } from "./deadline.ts";
import { box, gate, held, UpgradeResponse, USER, world } from "./imap-world.ts";
import { submitWorld } from "./submit-world.ts";

const LOGIN = 'a LOGIN sean@rafters.studio "correct horse"\r\n';
const T = Date.parse("2026-11-02T12:00:00.000Z");
const NONE = { told: 0, closed: 0, failed: 0 };

const names = (rows: Iterable<Record<string, unknown>>) => [...rows].map((row) => row["name"]);
/** The names a world's mailbox holds in one table. */
const registered = (
  w: Pick<ReturnType<typeof world>, "mailboxState">,
  table: "sessions" | "submit_sessions",
) => names(w.mailboxState.mem.sql.exec(`SELECT name FROM ${table} ORDER BY name`));
/** The lines logged as errors. */
const logged = () => vi.mocked(console.error).mock.calls.map((line) => line.join(" "));

beforeEach(() => {
  vi.stubGlobal("Response", UpgradeResponse);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  clock.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("revoke", () => {
  it("counts a name with no socket as told, not as failed, and forgets it", async () => {
    const b = box(
      async () => true,
      async () => 0,
    );
    await b.object.register("imap-one");
    await b.object.registerSubmission("submit-one");

    expect(await b.object.revoke()).toEqual({ told: 2, closed: 0, failed: 0 });
    expect(b.rows("SELECT name FROM sessions")).toEqual([]);
    expect(b.rows("SELECT name FROM submit_sessions")).toEqual([]);
  });

  it("closes IMAP sessions in a Worker with no submission binding, and keeps the submission name as failed", async () => {
    const b = box(
      async () => true,
      async () => 1,
      false,
    );
    await b.object.register("imap-one");
    await b.object.registerSubmission("submit-one");

    expect(await b.object.revoke()).toEqual({ told: 2, closed: 1, failed: 1 });
    expect(logged().filter((line) => line.startsWith("imap mailbox: revoking submit-one"))).toEqual(
      ["imap mailbox: revoking submit-one failed: Error"],
    );
    expect(names(b.rows("SELECT name FROM submit_sessions"))).toEqual(["submit-one"]);
  });

  it("counts a session that does not answer as failed, and tells it again the next time", async () => {
    const reached: string[] = [];
    const b = box(
      async () => true,
      (name) => {
        reached.push(name);
        return name === "silent" ? new Promise(() => {}) : Promise.resolve(1);
      },
      true,
      held.ImapMailbox,
    );
    await b.object.register("silent");
    await b.object.register("answering");
    /** One revoke, with the bound of what has not answered fired. */
    const revoke = async () => {
      const result = b.object.revoke();
      await new Promise((resolve) => setImmediate(resolve));
      expire("tell");
      return result;
    };

    expect(await revoke()).toEqual({ told: 2, closed: 1, failed: 1 });
    await revoke();
    expect(reached.filter((name) => name === "silent")).toHaveLength(2);
  });

  it("reaches no connection that has not logged in, and no session it has already closed", async () => {
    const empty = world();
    const full = world();
    const fresh = [await empty.connect(), await full.connect()];
    const loggedIn = await full.connect();
    await loggedIn.frame(LOGIN);
    const before = fresh.map((client) => client.server.text().length);

    expect(await empty.mailbox().revoke()).toEqual(NONE);
    expect(await full.mailbox().revoke()).toEqual({ told: 1, closed: 1, failed: 0 });
    expect(registered(full, "sessions")).toEqual([]);
    expect(await full.mailbox().revoke()).toEqual(NONE);
    expect(fresh.map((client) => client.server.text().length)).toEqual(before);
    expect(fresh.map((client) => client.server.closes)).toEqual([[], []]);
  });

  it("clears the hold timer of a session partway through a message", async () => {
    const w = submitWorld();
    const cleared = vi.spyOn(globalThis, "clearInterval");
    const client = await w.inData();
    await client.frame(`From: ${USER}\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\n\r\npart\r\n`);
    cleared.mockClear();

    await client.conn.object.revoked();

    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("does not recall a message already handed to the binding", async () => {
    const w = submitWorld();
    const client = await w.inData();
    const reached = gate();
    const answer = gate();
    w.hold.send = async () => {
      reached.open();
      await answer.promise;
    };
    const sending = client.frame(
      `From: ${USER}\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\n\r\nbody\r\n.\r\n`,
    );
    await reached.promise;

    await client.conn.object.revoked();
    const after = { text: client.text().length, own: client.own.length };
    answer.open();
    await sending;

    expect(w.handed).toHaveLength(1);
    expect(logged().filter((line) => line.includes("submit session: failed"))).toEqual([]);
    expect(client.text().endsWith("421 Credential revoked\r\n")).toBe(true);
    expect(client.text().length).toBe(after.text);
    expect(client.own.slice(after.own)).toEqual([]);
    expect(readState(client.state.mem.sql).size).toBe(0);
  });
});

describe("a registration that fails", () => {
  it("closes the IMAP session with 1011 and deletes its state", async () => {
    const w = world();
    w.swap.mailbox = { register: () => Promise.reject(new Error("refused")) };
    const client = await w.connect();

    await client.frame(LOGIN);

    // Never told it is logged in, not even before the close.
    expect(client.server.text()).not.toContain("a OK");
    expect(client.server.closes).toEqual([1011]);
    expect(readState(client.state.mem.sql).size).toBe(0);
  });

  it("closes the submission session with 1011 and deletes its state", async () => {
    const w = submitWorld();
    w.swap.mailbox = { registerSubmission: () => Promise.reject(new Error("refused")) };
    const client = await w.connect();

    await client.frame(`AUTH PLAIN ${btoa(`\0${USER}\0correct horse`)}\r\n`);

    // Never told it is logged in, not even before the close.
    expect(client.server.text()).not.toContain("235");
    expect(client.server.closes).toEqual([1011]);
    expect(readState(client.state.mem.sql).size).toBe(0);
  });
});

describe("a submission session that ends", () => {
  const ending = async () => {
    const w = submitWorld();
    const client = await w.loggedIn();
    expect(registered(w, "submit_sessions")).toEqual(["submit"]);
    return { w, client };
  };

  it.each(["quit", "close", "idle"] as const)("forgets its name: %s", async (way) => {
    clock.set(T);
    const { w, client } = await ending();

    if (way === "quit") await client.frame("QUIT\r\n");
    if (way === "close") await client.conn.object.webSocketClose(client.server.socket);
    if (way === "idle") {
      clock.set(T + 300_000);
      await client.fire();
    }

    expect(registered(w, "submit_sessions")).toEqual([]);
    expect(client.own).toContain("deleteAll");
  });

  it("logs a forget that rejects, and still deletes its state", async () => {
    const { w, client } = await ending();
    w.swap.mailbox = { forgetSubmission: () => Promise.reject(new Error("refused")) };

    await client.conn.object.webSocketClose(client.server.socket);

    expect(logged()).toEqual(["submit session: forget failed: Error"]);
    expect(client.own).toContain("deleteAll");
    expect(readState(client.state.mem.sql).size).toBe(0);
  });
});

describe("telling", () => {
  it("reaches IMAP sessions alone, never a submission name through the IMAP namespace", async () => {
    const b = box();
    await b.object.register("imap-one");
    await b.object.registerSubmission("submit-one");
    const ids = vi.spyOn(b.env.IMAP_SESSION, "idFromString");

    await b.object.setFlags(1, "replace", ["\\Seen"]);
    await b.state.settled();

    expect(b.told).toEqual(["imap-one"]);
    expect(ids.mock.calls).toEqual([["imap-one"]]);
    expect(b.rows("SELECT v FROM meta WHERE k = 'tell-owed'")).toEqual([]);
  });
});
