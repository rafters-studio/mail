import { describe, expect, it } from "vite-plus/test";
import { type LimiterPort, limited } from "../src/limited.ts";
import type { Login } from "../src/login.ts";

/** A limiter that allows every take, with the number of refunds it was asked for. */
function allowing(): LimiterPort & { refunds: () => number } {
  let refunds = 0;
  return {
    take: async () => true,
    refund: async () => {
      refunds += 1;
    },
    refunds: () => refunds,
  };
}

const correct: Login = async () => "box-a";

describe("limited", () => {
  it("gives null without calling the login when the limiter refuses", async () => {
    let calls = 0;
    const counted: Login = async () => ((calls += 1), "box-a");
    const refusing: LimiterPort = { take: async () => false, refund: async () => undefined };
    expect(await limited(() => refusing, counted)("u", "p", "a")).toBeNull();
    expect(calls).toBe(0);
  });

  it("rejects when the limiter's take rejects", async () => {
    const down: LimiterPort = {
      take: async () => {
        throw new Error("limiter down");
      },
      refund: async () => undefined,
    };
    await expect(limited(() => down, correct)("u", "p", "a")).rejects.toEqual(
      new Error("limiter down"),
    );
  });

  it("gives the slot back and rethrows when the login throws", async () => {
    const limiter = allowing();
    const failing: Login = async () => {
      throw new Error("store down");
    };
    await expect(limited(() => limiter, failing)("u", "p", "a")).rejects.toEqual(
      new Error("store down"),
    );
    expect(limiter.refunds()).toBe(1);
  });

  it("gives the slot back for a correct password and keeps it for a wrong one", async () => {
    const limiter = allowing();
    expect(await limited(() => limiter, correct)("u", "p", "a")).toBe("box-a");
    expect(limiter.refunds()).toBe(1);
    expect(
      await limited(
        () => limiter,
        async () => null,
      )("u", "p", "a"),
    ).toBeNull();
    expect(limiter.refunds()).toBe(1);
  });
});
