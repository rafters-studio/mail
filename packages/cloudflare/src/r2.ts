// The blob store (Cloudflare R2 Workers API): put "Stores the given value and metadata under the
// associated key." Each mailbox's bytes go under their own keyed hash, unchanged, with no
// metadata. R2's delete takes at most 1,000 keys.
import type { Blobs } from "@rafters/mail/receive";

/** The part of R2Bucket the blob store uses. */
export type R2Like = {
  put(key: string, value: Uint8Array): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
};

/** Cloudflare R2 Workers API: the bytes are put under their key as given, with no metadata. */
export function r2Blobs(bucket: R2Like): Blobs {
  return {
    put: async (key, bytes) => {
      await bucket.put(key, bytes);
    },
    erase: async (keys) => {
      for (let at = 0; at < keys.length; at += 1000) await bucket.delete(keys.slice(at, at + 1000));
    },
  };
}
