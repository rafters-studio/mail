// Revocation's logic (research 01a1a4c4): the rules of revoke, and of a registration that fails, that
// the scenarios in tests/workerd/revoke.feature do not show, on node:sqlite and in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { readState } from "../src/imap-objects.ts";
import { box, gate, UpgradeResponse, USER, world } from "./imap-world.ts";
import { submitWorld } from "./submit-world.ts";

const LOGIN = 'a LOGIN sean@rafters.studio "correct horse"\r\n';

const names = (rows: Iterable<Record<string, unknown>>) => [...rows].map((row) => row["name"]);
/** The lines logged as errors. */
const logged = () => vi.mocked(console.error).mock.calls.map((line) => line.join(" "));

beforeEach(() => {
  vi.stubGlobal("Response", UpgradeResponse);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("revoke", () => {
  it("closes IMAP sessions in a Worker with no submission binding, and keeps each submission name as failed", async () => {
    const b = box(
      async () => true,
      // One IMAP session has no socket left.
      async (name) => (name === "imap-gone" ? 0 : 1),
      false,
    );
    for (const name of ["imap-one", "imap-gone"]) await b.object.register(name);
    for (const name of ["submit-one", "submit-two", "submit-left"])
      await b.object.registerSubmission(name);
    await b.object.forgetSubmission("submit-left");

    expect(await b.object.revoke()).toEqual({ told: 4, closed: 1, failed: 2 });
    expect(logged().filter((line) => line.startsWith("imap mailbox: revoking submit-"))).toEqual([
      "imap mailbox: revoking submit-one failed: Error",
      "imap mailbox: revoking submit-two failed: Error",
    ]);
    expect(names(b.rows("SELECT name FROM submit_sessions"))).toEqual(["submit-one", "submit-two"]);
    expect(names(b.rows("SELECT name FROM sessions"))).toEqual(["imap-one"]);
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
