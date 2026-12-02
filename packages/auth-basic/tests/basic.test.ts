import { describe, expect, it } from "vite-plus/test";
import { basicStrategy } from "../src/basic.ts";
import { entryFor } from "../src/login.ts";

describe("basicStrategy", () => {
  it("rejects when the list is not JSON", async () => {
    await expect(basicStrategy(() => "{not json")("alice", "pw", "a")).rejects.toBeInstanceOf(
      SyntaxError,
    );
  });

  it("gives null when the list is not an array", async () => {
    const list = JSON.stringify({ user: "alice" });
    expect(await basicStrategy(() => list)("alice", "pw", "a")).toBeNull();
  });

  it("skips a malformed row and still logs in the entry after it", async () => {
    const malformed = { user: "mallory", mailbox: "box-m", salt: "zz", iterations: 1, hash: "00" };
    const list = JSON.stringify([malformed, await entryFor("alice", "box-a", "pw")]);
    expect(await basicStrategy(() => list)("mallory", "pw", "a")).toBeNull();
    expect(await basicStrategy(() => list)("alice", "pw", "a")).toBe("box-a");
  });
});
