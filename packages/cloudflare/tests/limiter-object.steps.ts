import { describeFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { feature, owns } from "../../core/tests/feature.ts";
import { type DurableObjectStateLike, limiterObject } from "../src/index.ts";
import { fakeState } from "./imap-world.ts";

const FR050 = await feature("FR-MAIL-050");

/** The base class the Worker hands over, reduced to what the limiter needs of it. */
class Base {
  constructor(_ctx: DurableObjectStateLike, _env: unknown) {}
}

const Limiter = limiterObject(Base);
type State = ReturnType<typeof fakeState>;
type Limiter = InstanceType<typeof Limiter>;

/** The tables a state's SQLite holds. */
const tables = (state: State): unknown[] => [
  ...state.mem.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'"),
];
/** The used count a state's window holds. */
const used = (state: State): unknown[] => [...state.mem.sql.exec("SELECT used FROM hits")];

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario("The window ends cleanly", ({ Given, When, Then, And }) => {
      const T = 1_800_000_000_000;
      let ended: { state: State; limiter: Limiter };
      let full: { state: State; limiter: Limiter };
      let clocked: { state: State; limiter: Limiter };
      let after: {
        refunded: unknown;
        tablesAfterRefund: unknown[];
        took: boolean;
        alarm: number | null;
        usedAfterTake: unknown[];
        eleventh: boolean;
        usedAfterEleventh: unknown[];
        clockedAlarm: number | null;
      };

      Given(
        "a limiter object whose window ended, and one with 10 takes in one window and no refund",
        async () => {
          const make = () => {
            const state = fakeState({ hex: "limiter" });
            return { state, limiter: new Limiter(state.ctx, {}) };
          };
          ended = make();
          await ended.limiter.take();
          await ended.limiter.alarm();
          full = make();
          for (let i = 0; i < 10; i += 1) await full.limiter.take();
          const state = fakeState({ hex: "clocked" });
          const Clocked = limiterObject(Base, { now: () => T });
          clocked = { state, limiter: new Clocked(state.ctx, {}) };
        },
      );

      When(
        "refund and then take run on the first, and an 11th take runs on the second",
        async () => {
          const refunded = await ended.limiter.refund();
          const tablesAfterRefund = tables(ended.state);
          const took = await ended.limiter.take();
          const eleventh = await full.limiter.take();
          // The And's limiter, given a clock, takes once here too.
          await clocked.limiter.take();
          after = {
            refunded,
            tablesAfterRefund,
            took,
            alarm: ended.state.alarm.at,
            usedAfterTake: used(ended.state),
            eleventh,
            usedAfterEleventh: used(full.state),
            clockedAlarm: clocked.state.alarm.at,
          };
        },
      );

      Then(
        "refund resolves and creates nothing, take gives true and starts a new window, and the 11th take gives false and leaves the used count at 10",
        () => {
          expect(after.refunded).toBeUndefined();
          expect(after.tablesAfterRefund).toEqual([]);
          expect(after.took).toBe(true);
          expect(after.alarm).not.toBeNull();
          expect(after.usedAfterTake).toEqual([{ used: 1 }]);
          expect(after.eleventh).toBe(false);
          expect(after.usedAfterEleventh).toEqual([{ used: 10 }]);
        },
      );

      And(
        "a limiter given a clock sets its window's alarm 300000 ms after that clock's time on its first take",
        () => {
          expect(after.clockedAlarm).toBe(T + 300_000);
        },
      );
    });
  },
  owns("FR-MAIL-050-c12"),
);
