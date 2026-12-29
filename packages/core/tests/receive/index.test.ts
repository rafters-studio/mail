import { describe, expect, test } from "vite-plus/test";
import { ZodError } from "zod";
import { createReceiver } from "../../src/receive/index.ts";
import { now } from "../env.ts";
import {
  delivery,
  golden,
  goldens,
  memoryStore,
  runCase,
  seedDirectory,
} from "../fixtures/receive.ts";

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

  test("a blob store that fails on the second put leaves no record for either mailbox", async () => {
    const store = memoryStore();
    const failure = new Error("the bucket is down");
    let puts = 0;
    const receive = createReceiver({
      directory: seedDirectory(),
      ...store.ports,
      blobs: {
        put: async (key, bytes) => {
          puts += 1;
          if (puts === 2) throw failure;
          await store.ports.blobs.put(key, bytes);
        },
      },
    });
    const both = delivery(["sean@rafters.studio", "support@rafters.studio"]);
    await expect(receive(both)).rejects.toBe(failure);
    expect(store.blobs.size).toBe(1);
    expect(store.rows.size).toBe(0);
  });

  test("without a random, a record id is still a UUIDv7 of the receipt time", async () => {
    const { rows } = await runCase("plain", null);
    const id = rows[0]?.id ?? "";
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16)).toBe(now().getTime());
  });

  test("a delivery with no recipient throws, and nothing is stored", async () => {
    const store = memoryStore();
    const receive = createReceiver({ directory: seedDirectory(), ...store.ports });
    await expect(receive(delivery([]))).rejects.toBeInstanceOf(ZodError);
    expect(store.blobs.size).toBe(0);
    expect(store.rows.size).toBe(0);
  });
});
