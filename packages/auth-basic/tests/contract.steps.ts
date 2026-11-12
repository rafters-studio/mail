import { describeFeature } from "@amiceli/vitest-cucumber";
import { expect, vi } from "vite-plus/test";
import { basicStrategy } from "../src/basic.ts";
import {
  type ClauseResult,
  type Counter,
  countHashes,
  type Make,
  runContract,
} from "../src/contract.ts";
import { derive, entryFor } from "../src/login.ts";
import { feature, owns } from "../../core/tests/feature.ts";

const FR050 = await feature("FR-MAIL-050");
// About 65 PBKDF2 hashes in one step: a hang guard, not a bound (NFR-MAIL-004).
vi.setConfig({ testTimeout: 60_000 });

/** The basic strategy built from the contract's seeds, as the fixture builds it. */
const basicMake: Make = async (seeds, raw) => {
  const entries = await Promise.all(seeds.map((s) => entryFor(s.user, s.mailbox, s.password)));
  return basicStrategy(() => JSON.stringify([...entries, ...raw.map((r) => r.value)]));
};
const never: Counter = async (work) => ({ value: await work(), work: 0 });

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario("The contract catches a wrong strategy", ({ Given, When, Then }) => {
      let wrong: { name: string; make: Make; count: Counter }[];
      let runs: { name: string; results: ClauseResult[] }[];

      Given(
        "a login that gives null for everyone, one that gives a mailbox for everyone, one that throws, one that hashes twice for an unknown user and once otherwise, and basic run with a counter that never counts",
        () => {
          wrong = [
            { name: "null", make: async () => async () => null, count: countHashes },
            { name: "mailbox", make: async () => async () => "box-a", count: countHashes },
            {
              name: "throws",
              make: async () => async () => {
                throw new Error("store down");
              },
              count: countHashes,
            },
            {
              name: "twice",
              make: async (seeds, raw) => {
                const basic = await basicMake(seeds, raw);
                const known = new Set(seeds.map((s) => s.user));
                return async (user, password, address) => {
                  if (!known.has(user)) await derive("x", "00".repeat(16), 1);
                  return basic(user, password, address);
                };
              },
              count: countHashes,
            },
            { name: "never counts", make: basicMake, count: never },
          ];
        },
      );

      When("the contract suite runs against each", async () => {
        runs = [];
        for (const w of wrong)
          runs.push({ name: w.name, results: await runContract(w.make, w.count) });
      });

      Then("at least one clause is not ok for each, and a throw shows in detail as threw", () => {
        for (const run of runs)
          expect(
            run.results.some((r) => !r.ok),
            run.name,
          ).toBe(true);
        const thrown = runs.find((r) => r.name === "throws");
        expect(thrown?.results.every((r) => r.detail?.startsWith("threw "))).toBe(true);
      });
    });
  },
  owns("FR-MAIL-050-c3"),
);
