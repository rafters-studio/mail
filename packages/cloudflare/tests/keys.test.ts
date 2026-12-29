// The keys of stored mail (RFC 2104), against node:crypto's HMAC as an independent reading of the rule.
import { createHmac } from "node:crypto";
import { describe, expect, test } from "vite-plus/test";
import { blobKey, holdHash, messageIdHash } from "../src/keys.ts";

const bytes = new TextEncoder().encode("a message");
const hmac = (label: string) =>
  createHmac("sha256", "secret").update(`${label}\0mbx\0a message`).digest("hex");

describe("keys", () => {
  test("each is HMAC-SHA256 of its label, a NUL, the mailbox, a NUL and the data", async () => {
    expect(await blobKey("secret", "mbx", bytes)).toBe(`mbx/${hmac("blob")}`);
    expect(await messageIdHash("secret", "mbx", "a message")).toBe(hmac("message-id"));
    expect(await holdHash("secret", "mbx", bytes)).toBe(hmac("hold"));
  });

  test("an empty secret is refused by name", async () => {
    await expect(blobKey("", "mbx", bytes)).rejects.toThrow("BLOB_SECRET is required");
  });
});
