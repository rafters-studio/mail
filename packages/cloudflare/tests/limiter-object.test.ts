import { describe, expect, it } from "vite-plus/test";
import { type DurableObjectStateLike, limiterObject } from "../src/index.ts";
import { fakeState } from "./imap-world.ts";

/** The base class the Worker hands over, reduced to what the limiter needs of it. */
class Base {
  constructor(_ctx: DurableObjectStateLike, _env: unknown) {}
}

const Limiter = limiterObject(Base);

/** A limiter on its own state. */
function make(Class = Limiter) {
  const state = fakeState({ hex: "limiter" });
  return { state, limiter: new Class(state.ctx, {}) };
}

describe("limiterObject", () => {
  it("refuses the 11th take of a window and leaves the count at 10", async () => {
    const { state, limiter } = make();
    for (let i = 0; i < 10; i += 1) expect(await limiter.take()).toBe(true);
    expect(await limiter.take()).toBe(false);
    expect([...state.mem.sql.exec("SELECT used FROM hits")]).toEqual([{ used: 10 }]);
  });

  it("gives a slot back on refund", async () => {
    const { state, limiter } = make();
    await limiter.take();
    await limiter.refund();
    expect([...state.mem.sql.exec("SELECT used FROM hits")]).toEqual([{ used: 0 }]);
  });

  it("leaves nothing when the window ends, and a refund after it changes nothing", async () => {
    const { state, limiter } = make();
    await limiter.take();
    await limiter.alarm();
    await limiter.refund();
    expect([...state.mem.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")]).toEqual(
      [],
    );
    expect(await limiter.take()).toBe(true);
    expect([...state.mem.sql.exec("SELECT used FROM hits")]).toEqual([{ used: 1 }]);
  });

  it("sets the window's alarm 300000 ms after its clock on the first take only", async () => {
    const T = 1_800_000_000_000;
    let clock = T;
    const { state, limiter } = make(limiterObject(Base, { now: () => clock }));
    await limiter.take();
    clock = T + 1_000;
    await limiter.take();
    expect(state.alarm.at).toBe(T + 300_000);
  });
});
