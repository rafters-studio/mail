import { describe, expect, test } from "vite-plus/test";
import { findMailbox, recipient } from "../../src/receive/index.ts";
import { memoryDirectory, seedDirectory } from "../fixtures/receive.ts";

const find = (address: string) => findMailbox(seedDirectory())(recipient(address));

describe("findMailbox", () => {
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
