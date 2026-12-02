import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vite-plus/test";
import { type CloudflareMessage, emailWorker } from "../src/index.ts";
import { receivingDb } from "./sqlite.ts";

const PLAIN = new Uint8Array(
  readFileSync(new URL("../../core/tests/fixtures/write/plain.expected.eml", import.meta.url)),
);

/** A message as Email Routing hands it to the Worker, its raw a real ReadableStream. */
function message(from: string, to: string, rawSize = PLAIN.byteLength) {
  const rejects: string[] = [];
  const m: CloudflareMessage = {
    from,
    to,
    raw: new Blob([PLAIN]).stream(),
    rawSize,
    setReject: (reason) => void rejects.push(reason),
  };
  return { m, rejects };
}

/** A mailbox namespace that records each ping by the name it was reached by, throwing when told to. */
function mailboxes(fail = false) {
  const pinged: unknown[] = [];
  const ns = {
    idFromName: (name: string) => name,
    idFromString: () => "by-string",
    newUniqueId: () => "unique",
    get: (id: unknown) => ({
      ping: async () => {
        pinged.push(id);
        if (fail) throw new Error("no answer");
      },
    }),
  };
  return { ns, pinged };
}

describe("emailWorker", () => {
  test("its export has the email handler alone, as Email Routing requires", () => {
    expect(Object.keys(emailWorker())).toEqual(["email"]);
  });

  test("an empty envelope sender is recorded as the null reverse-path", async () => {
    const world = receivingDb();
    const { m, rejects } = message("", "sean@rafters.studio");
    await emailWorker().email(m, world.env);
    expect(rejects).toEqual([]);
    expect([...world.blobs.values()]).toEqual([PLAIN]);
    expect(world.rows("deliveries")).toMatchObject([
      { mailbox: "mbx-sean", mail_from: null, via: "cloudflare" },
    ]);
  });

  test("bytes that do not match rawSize throw, and nothing is stored", async () => {
    const world = receivingDb();
    const { m } = message("mary@example.com", "sean@rafters.studio", PLAIN.byteLength + 1);
    await expect(emailWorker().email(m, world.env)).rejects.toThrow(
      "raw is 1522 bytes, rawSize says 1523",
    );
    expect(world.blobs.size).toBe(0);
    expect(world.rows("deliveries")).toEqual([]);
  });

  test("a reject is told to Cloudflare once, and nothing is stored", async () => {
    const world = receivingDb();
    const { m, rejects } = message("mary@example.com", "nobody@rafters.studio");
    await emailWorker().email(m, world.env);
    expect(rejects).toEqual(["No such user here"]);
    expect(world.blobs.size).toBe(0);
  });

  test("with IMAP_MAILBOX bound, an accept pings its mailbox, and a reject pings none", async () => {
    const { ns, pinged } = mailboxes();
    const env = { ...receivingDb().env, IMAP_MAILBOX: ns };
    await emailWorker().email(message("mary@example.com", "support@rafters.studio").m, env);
    await emailWorker().email(message("mary@example.com", "nobody@rafters.studio").m, env);
    expect(pinged).toEqual(["mbx-support"]);
  });

  test("a ping that throws is logged, and the message is still stored and not rejected", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const world = receivingDb();
    const { ns, pinged } = mailboxes(true);
    const { m, rejects } = message("mary@example.com", "sean@rafters.studio");
    await emailWorker().email(m, { ...world.env, IMAP_MAILBOX: ns });
    expect(pinged).toEqual(["mbx-sean"]);
    expect(rejects).toEqual([]);
    expect(world.rows("deliveries")).toHaveLength(1);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});
