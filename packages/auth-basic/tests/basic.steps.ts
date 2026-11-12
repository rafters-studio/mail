import { describeFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { basicStrategy } from "../src/basic.ts";
import { countHashes } from "../src/contract.ts";
import { entryFor } from "../src/login.ts";
import { feature, owns } from "../../core/tests/feature.ts";

const FR050 = await feature("FR-MAIL-050");

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario("A list that is wrong is handled", ({ Given, When, Then }) => {
      let lists: { notJson: string; notArray: string; mixed: string };
      let password: string;
      let results: {
        notJson: unknown;
        notArray: { value: string | null; work: number };
        valid: { value: string | null; work: number };
        malformed: { value: string | null; work: number };
      };

      Given(
        "a list that is not JSON, JSON that is not an array, and an array with one malformed row and one valid entry",
        async () => {
          password = "correct horse";
          const valid = await entryFor("alice", "box-a", password);
          const malformed = {
            user: "mallory",
            mailbox: "box-m",
            salt: "zz",
            iterations: 1,
            hash: "00",
          };
          lists = {
            notJson: "{not json",
            notArray: JSON.stringify({ user: "alice" }),
            mixed: JSON.stringify([malformed, valid]),
          };
        },
      );

      When("a login runs against each", async () => {
        const notJson = await basicStrategy(() => lists.notJson)("alice", password, "a").catch(
          (e: unknown) => e,
        );
        results = {
          notJson,
          notArray: await countHashes(() =>
            basicStrategy(() => lists.notArray)("alice", password, "a"),
          ),
          valid: await countHashes(() => basicStrategy(() => lists.mixed)("alice", password, "a")),
          malformed: await countHashes(() =>
            basicStrategy(() => lists.mixed)("mallory", password, "a"),
          ),
        };
      });

      Then(
        "the first rejects, the second gives null after one hash, and on the third the valid entry logs in and the malformed row gives null after one hash",
        () => {
          expect(results.notJson).toBeInstanceOf(SyntaxError);
          expect(results.notArray).toEqual({ value: null, work: 1 });
          expect(results.valid).toEqual({ value: "box-a", work: 1 });
          expect(results.malformed).toEqual({ value: null, work: 1 });
        },
      );
    });
  },
  owns("FR-MAIL-050-c7"),
);
