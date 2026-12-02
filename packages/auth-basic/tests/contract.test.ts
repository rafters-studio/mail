import { describe, expect, it } from "vite-plus/test";
import { countHashes, type Make, runContract } from "../src/contract.ts";

describe("runContract", () => {
  it("reports a login that throws as threw, with no work", async () => {
    const throwing: Make = async () => async () => {
      throw new Error("store down");
    };
    const results = await runContract(throwing, countHashes);
    expect(results).toHaveLength(15);
    for (const r of results) {
      expect(r).toMatchObject({ ok: false, work: -1, detail: "threw Error: store down" });
    }
  });

  it("reports a wrong answer as what it got", async () => {
    const everyone: Make = async () => async () => "box-z";
    const results = await runContract(everyone, countHashes);
    expect(results[2]).toEqual({
      name: "wrong password is null, and the counter sees its work",
      ok: false,
      work: 0,
      detail: "got box-z, work 0",
    });
  });

  it("fails the wrong-password clause when the counter sees no work", async () => {
    const table: Make = async (seeds) => async (user, password) =>
      seeds.find((s) => s.user === user && s.password === password)?.mailbox ?? null;
    const results = await runContract(table, countHashes);
    expect(results[2]).toMatchObject({ ok: false, detail: "the counter saw no work, work 0" });
  });
});
