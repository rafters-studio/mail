// Receiving on local workerd: Email Routing hands the Worker a message, and D1 and R2 keep it.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { type Fixture, route, startFixture } from "./harness.ts";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../core/tests/fixtures/write/${name}.expected.eml`, import.meta.url),
    ),
  );
const PLAIN = fixture("plain");
const INTL = fixture("intl");
const RICH = fixture("rich");
const MIGRATION = readFileSync(
  new URL("../../migrations/0001_receiving.sql", import.meta.url),
  "utf8",
);
// The seed directory of reference 01a19a9e: rafters.studio has no catch-all, and quiet.otter.4821 is switched off.
const SEED = `
INSERT INTO mailboxes (id) VALUES ('mbx-sean'), ('mbx-ops'), ('mbx-lists'), ('mbx-support');
INSERT INTO domains (name, postmaster, catch_all, masking) VALUES
  ('rafters.studio', 'mbx-ops', NULL, 1),
  ('xn--exempl-gva.fr', 'mbx-ops', 'mbx-sean', 0);
INSERT INTO addresses (local, domain, mailbox, enabled, mask_shown, mask_label, mask_created_at) VALUES
  ('sean', 'rafters.studio', 'mbx-sean', 1, NULL, NULL, NULL),
  ('silvius', 'rafters.studio', 'mbx-sean', 1, NULL, NULL, NULL),
  ('sean+lists', 'rafters.studio', 'mbx-lists', 1, NULL, NULL, NULL),
  ('support', 'rafters.studio', 'mbx-support', 1, NULL, NULL, NULL),
  ('quietotter4821', 'rafters.studio', 'mbx-sean', 0, 'quiet.otter.4821', 'bike shop', '2026-03-01T09:00:00.000Z');
`;
const SEAN = "sean@rafters.studio";
const MARY = "mary@example.com";

type Kept = {
  rows: { blob: string; mailbox: string; via: string }[];
  blobs: Record<string, string>;
};
type Handed = { status: number; text: string };

const binary = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const post = (worker: Fixture, path: string, body: string | Uint8Array) =>
  worker.fetch(`http://fixture${path}`, { method: "POST", body });

/** Empties the Worker's database and bucket, then applies the migration and this SQL. */
async function reset(worker: Fixture, sql: string): Promise<void> {
  await post(worker, "/fixture/reset", MIGRATION + sql);
}

/** Local Email Routing hands the Worker one message, and answers 200 unless the Worker rejected it. */
async function routed(worker: Fixture, from: string, to: string, raw: Uint8Array): Promise<Handed> {
  const query = new URLSearchParams({ from, to });
  const answer = await post(worker, `/cdn-cgi/local/email?${query}`, raw);
  return { status: answer.status, text: await answer.text() };
}

/** What the Worker's D1 and R2 hold. */
async function kept(worker: Fixture): Promise<Kept> {
  const answer = await worker.fetch("http://fixture/fixture/kept");
  return (await answer.json()) as Kept;
}

const feature = await loadFeature(new URL("./receive.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario, BeforeAllScenarios, AfterAllScenarios }) => {
  let worker: Fixture;

  BeforeAllScenarios(async () => {
    worker = await startFixture(new URL("./receive-wrangler.jsonc", import.meta.url));
  });
  AfterAllScenarios(async () => {
    await worker.dispose();
  });

  Scenario("Mail sent to a person's address is received and kept once", ({ Given, When, Then }) => {
    let handed: Handed[];
    let bounce: unknown;

    Given("the receiving Worker with the seed directory", async () => {
      await reset(worker, SEED);
    });

    When(
      "Cloudflare Email Routing hands it a message for a person's address, twice, and one with an empty envelope sender",
      async () => {
        handed = [await routed(worker, MARY, SEAN, PLAIN), await routed(worker, MARY, SEAN, PLAIN)];
        const query = new URLSearchParams({ from: "", to: SEAN });
        bounce = await (await post(worker, `/fixture/hand?${query}`, INTL)).json();
      },
    );

    Then("the person's mailbox holds each message once, and nothing is rejected", async () => {
      expect(handed.map(({ status }) => status)).toEqual([200, 200]);
      expect(bounce).toEqual({ rejected: null });
      const { rows, blobs } = await kept(worker);
      expect(rows.map(({ mailbox, via }) => [mailbox, via])).toEqual([
        ["mbx-sean", "cloudflare"],
        ["mbx-sean", "cloudflare"],
      ]);
      expect(rows.map(({ blob }) => blobs[blob]).sort()).toEqual(
        [binary(PLAIN), binary(INTL)].sort(),
      );
      expect(Object.keys(blobs)).toHaveLength(2);
    });
  });

  Scenario("Mail with garbage in its header is still received", ({ Given, When, Then }) => {
    // A header field whose value is control characters and bytes that are not UTF-8.
    const garbage = new Uint8Array([
      ...Buffer.from("X-Junk: ", "latin1"),
      0x01,
      0x1b,
      0x07,
      0x7f,
      0xff,
      0xfe,
      0x0d,
      0x0a,
      ...RICH,
    ]);
    let handed: Handed;

    Given("the receiving Worker with the seed directory", async () => {
      await reset(worker, SEED);
    });

    When(
      "Cloudflare Email Routing hands it a message whose header cannot be read, for a person's address",
      async () => {
        handed = await routed(worker, MARY, SEAN, garbage);
      },
    );

    Then("the message is kept for that mailbox", async () => {
      expect(handed.status).toBe(200);
      const { rows, blobs } = await kept(worker);
      expect(rows.map(({ mailbox }) => mailbox)).toEqual(["mbx-sean"]);
      expect(rows.map(({ blob }) => blobs[blob])).toEqual([binary(garbage)]);
    });
  });

  Scenario(
    "Mail to a switched-off masked address is accepted and dropped",
    ({ Given, When, Then }) => {
      let handed: Handed;

      Given("the receiving Worker, and a masked address a person has switched off", async () => {
        await reset(worker, SEED);
      });

      When("Cloudflare Email Routing hands it a message for that address", async () => {
        handed = await routed(worker, MARY, "quiet.otter.4821@rafters.studio", PLAIN);
      });

      Then("the message is accepted and nothing is kept", async () => {
        expect(handed).toEqual({ status: 200, text: "Worker successfully processed email" });
        expect(await kept(worker)).toEqual({ rows: [], blobs: {} });
      });
    },
  );

  Scenario("Mail for no one is refused", ({ Given, When, Then }) => {
    let handed: Handed;

    Given(
      "the receiving Worker with the seed directory, where the domain has no catch-all",
      async () => {
        await reset(worker, SEED);
      },
    );

    When(
      "Cloudflare Email Routing hands it a message for an address the directory does not hold",
      async () => {
        handed = await routed(worker, MARY, "nobody@rafters.studio", PLAIN);
      },
    );

    Then('the Worker refuses it with "No such user here", and nothing is kept', async () => {
      expect(handed).toEqual({
        status: 400,
        text: "Worker rejected email with the following reason: No such user here",
      });
      expect(await kept(worker)).toEqual({ rows: [], blobs: {} });
    });
  });

  Scenario(
    "An operator writing the directory by SQL cannot break its rules",
    ({ Given, When, Then }) => {
      let refused: unknown[];
      const insert = async (sql: string) => (await post(worker, "/fixture/insert", sql)).json();

      Given("the receiving migration applied", async () => {
        await reset(worker, "INSERT INTO mailboxes (id) VALUES ('mbx-sean');");
      });

      When(
        "the operator inserts a domain with no postmaster, and an address with a shown form and no label",
        async () => {
          refused = [await insert("INSERT INTO domains (name) VALUES ('rafters.studio')")];
          // The domain the address names is written rightly, so only the missing label can refuse it.
          refused.push(
            await insert(
              "INSERT INTO domains (name, postmaster) VALUES ('rafters.studio', 'mbx-sean')",
            ),
            await insert(
              "INSERT INTO addresses (local, domain, mailbox, mask_shown, mask_created_at) VALUES ('quietotter4821', 'rafters.studio', 'mbx-sean', 'quiet.otter.4821', '2026-03-01T09:00:00.000Z')",
            ),
          );
        },
      );

      Then("both inserts are refused", async () => {
        expect(refused).toMatchObject([{ refused: true }, { refused: false }, { refused: true }]);
        expect(refused).toMatchObject([
          { why: expect.stringContaining("NOT NULL constraint failed: domains.postmaster") },
          {},
          { why: expect.stringContaining("CHECK constraint failed") },
        ]);
        expect(await route(worker, "/fixture/kept")).toEqual({ rows: [], blobs: {} });
      });
    },
  );
});
