// Receiving, as a developer uses it: createReceiver over their own directory, blob store and delivery log.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { createReceiver, type Receiver, type Verdict } from "../src/receive/index.ts";
import { delivery, intl, memoryStore, seedDirectory } from "./fixtures/receive.ts";

const feature = await loadFeature(new URL("./receive.feature", import.meta.url).pathname);
const BOTH = ["sean@rafters.studio", "support@rafters.studio"];

describeFeature(feature, ({ Scenario }) => {
  Scenario("A developer receives a delivery for two mailboxes", ({ Given, When, Then }) => {
    let store: ReturnType<typeof memoryStore>;
    let receive: Receiver;
    let verdicts: Verdict[];
    let afterFirst: number;

    Given("a receiver made with createReceiver over the seed directory", () => {
      store = memoryStore();
      receive = createReceiver({ directory: seedDirectory(), ...store.ports });
    });

    When(
      "it receives one message for two addresses, and then the same delivery again",
      async () => {
        verdicts = [await receive(delivery(BOTH, intl))];
        afterFirst = store.rows.size;
        verdicts.push(await receive(delivery(BOTH, intl)));
      },
    );

    Then(
      "each mailbox holds the delivered bytes once, and the second delivery adds nothing",
      () => {
        const accept = { kind: "accept", mailboxes: ["mbx-sean", "mbx-support"] };
        expect(verdicts).toEqual([accept, accept]);
        const rows = [...store.rows.values()];
        expect(rows.map((row) => row.mailbox)).toEqual(["mbx-sean", "mbx-support"]);
        for (const row of rows) expect(store.blobs.get(row.blob)).toEqual(intl);
        expect(store.blobs.size).toBe(1);
        expect(afterFirst).toBe(2);
      },
    );
  });
});
