import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { basicStrategy } from "../../src/basic.ts";
import { type ClauseResult, countHashes, type Make, runContract } from "../../src/contract.ts";
import { derive, entryFor } from "../../src/login.ts";

const feature = await loadFeature(new URL("./login.feature", import.meta.url).pathname);

describeFeature(
  feature,
  ({ Scenario }) => {
    Scenario(
      "A developer checks a login strategy against the contract",
      ({ Given, When, Then }) => {
        let prebuilt: Make;
        let twice: Make;
        let results: { prebuilt: ClauseResult[]; twice: ClauseResult[] };

        Given("the contract suite from @rafters/mail-auth-basic/contract", () => {
          prebuilt = async (seeds, raw) => {
            const entries = await Promise.all(
              seeds.map((s) => entryFor(s.user, s.mailbox, s.password)),
            );
            return basicStrategy(() => JSON.stringify([...entries, ...raw.map((r) => r.value)]));
          };
          twice = async (seeds, raw) => {
            const basic = await prebuilt(seeds, raw);
            const known = new Set(seeds.map((s) => s.user));
            return async (user, password, address) => {
              if (!known.has(user)) await derive("x", "00".repeat(16), 1);
              return basic(user, password, address);
            };
          };
        });

        When(
          "a developer runs it on the prebuilt login, and on a login that hashes twice for an unknown user",
          async () => {
            results = {
              prebuilt: await runContract(prebuilt, countHashes),
              twice: await runContract(twice, countHashes),
            };
          },
        );

        Then(
          "every clause passes for the first, and at least one clause fails for the second",
          () => {
            expect(results.prebuilt).toHaveLength(15);
            for (const r of results.prebuilt)
              expect(r, r.name).toMatchObject({ ok: true, work: 1 });
            expect(results.twice.filter((r) => !r.ok).length).toBeGreaterThan(0);
          },
        );
      },
    );
  },
  { includeTags: ["criterion-7"] },
);
