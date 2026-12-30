import { describe, expect, test } from "vite-plus/test";
import { createReceiver } from "../../src/receive/index.ts";
import { delivery, golden, goldens, memoryStore, seedDirectory } from "../fixtures/receive.ts";

const CASES = Object.keys(goldens).map((name) => name as keyof typeof goldens);

describe("createReceiver", () => {
  test.each(CASES)("the reference golden %s", async (name) => {
    expect(await golden(name)).toEqual(goldens[name]);
  });

  test("the bytes are stored before any record, so a failed record leaves the bytes", async () => {
    const store = memoryStore();
    const failure = new Error("the log is down");
    const receive = createReceiver({
      directory: seedDirectory(),
      blobs: store.ports.blobs,
      blobKey: store.ports.blobKey,
      deliveries: { record: () => Promise.reject(failure) },
    });
    await expect(receive(delivery(["sean@rafters.studio"]))).rejects.toBe(failure);
    expect(store.blobs.size).toBe(1);
  });
});
