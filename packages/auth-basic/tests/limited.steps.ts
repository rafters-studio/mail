import { describeFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { type LimiterPort, limited } from "../src/limited.ts";
import type { Login } from "../src/login.ts";
import { feature, owns } from "../../core/tests/feature.ts";

const FR050 = await feature("FR-MAIL-050");

/** An in-memory fixed window of 10, the shape limiterObject meets. */
function memoryLimiter(): LimiterPort & { used: () => number; refunds: () => number } {
  let used = 0;
  let refunds = 0;
  return {
    take: async () => (used >= 10 ? false : ((used += 1), true)),
    refund: async () => {
      refunds += 1;
      used = Math.max(used - 1, 0);
    },
    used: () => used,
    refunds: () => refunds,
  };
}

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario("limited does what its limiter says", ({ Given, When, Then }) => {
      let takeRejects: LimiterPort;
      let refundRejects: LimiterPort;
      let refusing: LimiterPort;
      let nullRefunds: number;
      let calls: number;
      let outcomes: { rejected: unknown[]; refused: string | null; nulled: string | null };

      Given(
        "a limiter whose take or refund rejects, one whose take gives false, and a wrapped strategy that gives null",
        () => {
          const boom = async (): Promise<never> => {
            throw new Error("limiter down");
          };
          takeRejects = { take: boom, refund: async () => undefined };
          refundRejects = { take: async () => true, refund: boom };
          refusing = { take: async () => false, refund: async () => undefined };
          calls = 0;
          nullRefunds = 0;
        },
      );

      When("a login runs through limited against each", async () => {
        // The refund-rejects limiter is reached through a correct login, the one path that refunds.
        const correct: Login = async () => "box-a";
        const counted: Login = async () => ((calls += 1), "box-a");
        const nulls: Login = async () => null;
        const rejected = [
          await limited(() => takeRejects, correct)("u", "p", "a").catch((e: unknown) => e),
          await limited(() => refundRejects, correct)("u", "p", "a").catch((e: unknown) => e),
        ];
        const refused = await limited(() => refusing, counted)("u", "p", "a");
        const watched: LimiterPort = {
          take: async () => true,
          refund: async () => {
            nullRefunds += 1;
          },
        };
        const nulled = await limited(() => watched, nulls)("u", "p", "a");
        outcomes = { rejected, refused, nulled };
      });

      Then(
        "the login rejects; it gives null without calling the wrapped strategy; and refund is not called",
        () => {
          for (const e of outcomes.rejected) expect(e).toEqual(new Error("limiter down"));
          expect(outcomes.refused).toBeNull();
          expect(calls).toBe(0);
          expect(outcomes.nulled).toBeNull();
          expect(nullRefunds).toBe(0);
        },
      );
    });

    Scenario("A correct password survives a store outage", ({ Given, When, Then, And }) => {
      let limiter: ReturnType<typeof memoryLimiter>;
      let failing: boolean;
      let reached: number;
      let login: Login;
      let thrown: unknown[];
      let mailbox: string | null;
      let wrongReached: number;

      Given("limited around a login that throws on 30 attempts in a row from one address", () => {
        limiter = memoryLimiter();
        failing = true;
        reached = 0;
        login = limited(
          () => limiter,
          async (_user, password) => {
            reached += 1;
            if (failing) throw new Error("store down");
            return password === "right" ? "box-a" : null;
          },
        );
      });

      When("the login then stops throwing and the correct password is sent", async () => {
        thrown = [];
        for (let i = 0; i < 30; i += 1)
          thrown.push(await login("u", "right", "a").catch((e: unknown) => e));
        failing = false;
        mailbox = await login("u", "right", "a");
        // The And's wrong passwords, sent from that address after the correct one.
        reached = 0;
        for (let i = 0; i < 30; i += 1) await login("u", "wrong", "a");
        wrongReached = reached;
      });

      Then("each of the 30 rejects with what the login threw, never null", () => {
        expect(thrown).toHaveLength(30);
        for (const e of thrown) expect(e).toEqual(new Error("store down"));
      });

      And("the correct password gets its mailbox", () => {
        expect(mailbox).toBe("box-a");
      });

      And("wrong passwords from that address still reach the login at most 10 times", () => {
        expect(wrongReached).toBeLessThanOrEqual(10);
      });
    });
  },
  owns("FR-MAIL-050-c14", "FR-MAIL-050-c19"),
);
