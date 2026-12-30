import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vite-plus/test";
import { type CloudflareMessage, emailWorker } from "../src/index.ts";
import { receivingDb } from "./sqlite.ts";

const PLAIN = new Uint8Array(
  readFileSync(new URL("../../core/tests/fixtures/write/plain.expected.eml", import.meta.url)),
);

/** A message as Email Routing hands it to the Worker, its raw a real ReadableStream. */
function message(to: string, rawSize = PLAIN.byteLength) {
  const rejects: string[] = [];
  const m: CloudflareMessage = {
    from: "mary@example.com",
    to,
    raw: new Blob([PLAIN]).stream(),
    rawSize,
    setReject: (reason) => void rejects.push(reason),
  };
  return { m, rejects };
}

describe("emailWorker", () => {
  test("bytes that do not match rawSize throw, and nothing is stored", async () => {
    const world = receivingDb();
    const { m } = message("sean@rafters.studio", PLAIN.byteLength + 1);
    await expect(emailWorker().email(m, world.env)).rejects.toThrow(
      "raw is 1522 bytes, rawSize says 1523",
    );
    expect(world.blobs.size).toBe(0);
    expect(world.rows("deliveries")).toEqual([]);
  });

  test("a ping that throws is logged, and the message is still stored and not rejected", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const world = receivingDb();
    const { ns, pinged } = world.mailboxes(true);
    const { m, rejects } = message("sean@rafters.studio");
    await emailWorker().email(m, { ...world.env, IMAP_MAILBOX: ns });
    expect(pinged).toEqual(["mbx-sean"]);
    expect(rejects).toEqual([]);
    expect(world.rows("deliveries")).toHaveLength(1);
    expect(logged.mock.calls).toEqual([["imap ping failed for mailbox mbx-sean: Error"]]);
    logged.mockRestore();
  });
});
