import { describe, expect, test } from "vite-plus/test";
import { d1Deliveries, d1Directory } from "../src/index.ts";
import { receivingDb } from "./sqlite.ts";

describe("d1Directory", () => {
  test("a domain row reads as the core's domain, 1 as true", async () => {
    expect(await d1Directory(receivingDb().d1).domain("rafters.studio")).toEqual({
      name: "rafters.studio",
      postmaster: "mbx-ops",
      catchAll: null,
      masking: true,
    });
  });

  test("an address row reads as the core's address, its three mask columns as one mask", async () => {
    const directory = d1Directory(receivingDb().d1);
    expect(await directory.address("quietotter4821", "rafters.studio")).toEqual({
      local: "quietotter4821",
      domain: "rafters.studio",
      mailbox: "mbx-sean",
      enabled: false,
      mask: {
        shown: "quiet.otter.4821",
        label: "bike shop",
        createdAt: new Date("2026-03-01T09:00:00Z"),
      },
    });
    expect(await directory.address("sean", "rafters.studio")).toMatchObject({
      enabled: true,
      mask: null,
    });
  });

  test("a row the directory does not hold is null", async () => {
    const directory = d1Directory(receivingDb().d1);
    expect(await directory.domain("elsewhere.org")).toBeNull();
    expect(await directory.address("nobody", "rafters.studio")).toBeNull();
  });

  test("a row written wrong throws", async () => {
    const { db, d1 } = receivingDb();
    db.exec(
      "INSERT INTO addresses (local, domain, mailbox, mask_shown, mask_label, mask_created_at) VALUES ('bad', 'rafters.studio', 'mbx-sean', 'b.a.d', 'x', 'not a date');",
    );
    await expect(d1Directory(d1).address("bad", "rafters.studio")).rejects.toMatchObject({
      name: "ZodError",
    });
  });
});

test("d1Deliveries records one row for the same blob and mailbox", async () => {
  const { d1, rows } = receivingDb();
  const row = {
    id: "019cafbf-c600-7001-8203-040506070809",
    blob: "sha256/56256d5ce9ab71f847f0e609fe1aed13f3e4b59aec4740424fbb26991d9ab30b",
    mailbox: "mbx-sean",
    mailFrom: "mary@example.com",
    rcptTo: "sean@rafters.studio",
    receivedAt: new Date("2026-03-02T17:00:00Z"),
    via: "cloudflare",
  };
  await d1Deliveries(d1).record(row);
  await d1Deliveries(d1).record({ ...row, id: "019cafbf-c600-7001-8203-04050607080a" });
  expect(rows("deliveries")).toHaveLength(1);
});
