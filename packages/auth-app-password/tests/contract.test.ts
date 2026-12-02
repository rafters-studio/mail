import { describe, expect, it } from "vite-plus/test";
import { appPasswordLogin } from "../src/app-password.ts";
import { type Counter, type Make, runContract, type Seed } from "../src/contract.ts";
import { fakeApi } from "./fake-api.ts";

const READ = { imap: ["connect"] };

/** The strategy's own work, in verify calls. */
const verifies =
  (api: { calls: () => number }): Counter =>
  async (work) => {
    const before = api.calls();
    const value = await work();
    return { value, work: api.calls() - before };
  };

const keysOf = (seeds: Seed[]) =>
  seeds.map((s, i) => ({
    id: `key-${i}`,
    email: s.user.toLowerCase(),
    password: s.password,
    permissions: READ,
  }));
const mailboxFor =
  (seeds: Seed[]) =>
  async ({ email }: { email: string }) =>
    seeds.find((s) => s.user.toLowerCase() === email)?.mailbox ?? null;

describe("runContract", () => {
  it("passes every clause for the app-password strategy, counting verify calls", async () => {
    let api = fakeApi([]);
    const make: Make = async (seeds) => {
      api = fakeApi(keysOf(seeds));
      return appPasswordLogin(api, "mail.test", mailboxFor(seeds), READ);
    };
    // The counter reads the api the strategy was made over, which `make` builds first.
    const count: Counter = (work) => verifies(api)(work);
    const results = await runContract(make, count);
    expect(results).toHaveLength(13);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results[2]?.work).toBe(1);
    expect(results[3]?.work).toBe(1);
  });

  it("fails a strategy that verifies twice for an unknown user", async () => {
    let api = fakeApi([]);
    const make: Make = async (seeds) => {
      api = fakeApi(keysOf(seeds));
      const inner = appPasswordLogin(api, "mail.test", mailboxFor(seeds), READ);
      return async (user, password, address) => {
        const answer = await inner(user, password, address);
        if (user.includes("nobody")) await inner(user, password, address);
        return answer;
      };
    };
    const results = await runContract(make, (work) => verifies(api)(work));
    const failed = results.filter((r) => !r.ok);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.name).toBe("unknown user is null and does the work of a wrong password");
    expect(failed[0]?.detail).toBe("a wrong password did 1, work 2");
  });

  it("reports a login that throws as threw, with no work", async () => {
    const throwing: Make = async () => async () => {
      throw new Error("store down");
    };
    const results = await runContract(throwing, async (work) => ({ value: await work(), work: 0 }));
    expect(results).toHaveLength(13);
    for (const r of results) {
      expect(r).toMatchObject({ ok: false, work: -1, detail: "threw Error: store down" });
    }
  });

  it("reports a wrong answer as what it got", async () => {
    const everyone: Make = async () => async () => "box-z";
    const results = await runContract(everyone, async (work) => ({ value: await work(), work: 0 }));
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
    const results = await runContract(table, async (work) => ({ value: await work(), work: 0 }));
    expect(results[2]).toMatchObject({ ok: false, detail: "the counter saw no work, work 0" });
  });
});
