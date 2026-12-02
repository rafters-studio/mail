import { describe, expect, test } from "vite-plus/test";
import { domainSchema, findMailbox, recipient } from "../../src/receive/index.ts";
import { memoryDirectory, seedDirectory } from "../fixtures/receive.ts";

const find = (address: string) => findMailbox(seedDirectory())(recipient(address));

describe("findMailbox", () => {
  test.each([
    ["S.e.a.n@Rafters.Studio", "mbx-sean"],
    ["sean+lists@rafters.studio", "mbx-lists"],
    ["se.an+receipts.2026@rafters.studio", "mbx-sean"],
    ["PostMaster@rafters.studio", "mbx-ops"],
    ["anyone@EXEMPLÉ.FR", "mbx-sean"],
  ])("%s finds %s", async (address, mailbox) => {
    expect(await find(address)).toEqual({ mailbox, enabled: true });
  });

  test.each([
    "nobody@rafters.studio",
    "sean@elsewhere.org",
    "sean@rafters.studio:25",
    "@xn--exempl-gva.fr",
    "+tag@xn--exempl-gva.fr",
    "postmaster",
  ])("%s finds nothing", async (address) => {
    expect(await find(address)).toBeNull();
  });

  test("a switched-off address is found switched off, however it is written", async () => {
    expect(await find("quiet.otter.4821@rafters.studio")).toEqual({
      mailbox: "mbx-sean",
      enabled: false,
    });
  });

  test("a switched-off address is not caught by its domain's catch-all", async () => {
    const directory = memoryDirectory(
      [{ name: "example.org", postmaster: "mbx-ops", catchAll: "mbx-all", masking: false }],
      [{ local: "old", domain: "example.org", mailbox: "mbx-sean", enabled: false, mask: null }],
    );
    expect(await findMailbox(directory)(recipient("old@example.org"))).toEqual({
      mailbox: "mbx-sean",
      enabled: false,
    });
  });
});

test("a domain cannot be written without a postmaster", () => {
  const row = { name: "rafters.studio", catchAll: null, masking: false };
  expect(domainSchema.safeParse(row).success).toBe(false);
  expect(domainSchema.safeParse({ ...row, postmaster: "mbx-ops" }).success).toBe(true);
});
