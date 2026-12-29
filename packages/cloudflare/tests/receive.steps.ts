// The receiving Worker and its D1 and R2 ports on node:sqlite and a Map, handed messages as Email Routing hands them.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { type CloudflareMessage, emailWorker } from "../src/index.ts";
import { receivingDb, receivingTables } from "./sqlite.ts";

const golden = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../core/tests/fixtures/write/${name}.expected.eml`, import.meta.url)),
  );
const PLAIN = golden("plain");
const INTL = golden("intl");
const SEAN = "sean@rafters.studio";
const MARY = "mary@example.com";

type World = ReturnType<typeof receivingDb>;

/** Email Routing hands the Worker one message, and the reasons it was rejected with come back. */
async function hand(
  env: Parameters<ReturnType<typeof emailWorker>["email"]>[1],
  from: string,
  to: string,
  raw = PLAIN,
): Promise<string[]> {
  const rejects: string[] = [];
  const message: CloudflareMessage = {
    from,
    to,
    raw: new Blob([new Uint8Array(raw)]).stream(),
    rawSize: raw.byteLength,
    setReject: (reason) => void rejects.push(reason),
  };
  await emailWorker().email(message, env);
  return rejects;
}

/** The bytes each delivery row points at, by mailbox. */
const kept = (world: World) =>
  world.rows("deliveries").map((row) => [row["mailbox"], world.blobs.get(String(row["blob"]))]);

const feature = await loadFeature(new URL("./receive.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario }) => {
  Scenario("Mail sent to a person's address is received and kept once", ({ Given, When, Then }) => {
    let world: World;
    let rejects: string[];

    Given("the receiving Worker with the seed directory", () => {
      world = receivingDb();
    });

    When(
      "Cloudflare Email Routing hands it a message for a person's address, twice, and one with an empty envelope sender",
      async () => {
        rejects = [
          ...(await hand(world.env, MARY, SEAN)),
          ...(await hand(world.env, MARY, SEAN)),
          ...(await hand(world.env, "", SEAN, INTL)),
        ];
      },
    );

    Then("the person's mailbox holds each message once, and nothing is rejected", () => {
      expect(rejects).toEqual([]);
      expect(kept(world)).toEqual([
        ["mbx-sean", PLAIN],
        ["mbx-sean", INTL],
      ]);
      expect(world.blobs.size).toBe(2);
    });
  });

  Scenario("Mail with garbage in its header is still received", ({ Given, When, Then }) => {
    const garbage = new Uint8Array([0x00, 0x01, 0x1b, 0x07, 0x7f, 0x0d, 0x0a, ...PLAIN]);
    let world: World;
    let rejects: string[];

    Given("the receiving Worker with the seed directory", () => {
      world = receivingDb();
    });

    When(
      "Cloudflare Email Routing hands it a message whose header cannot be read, for a person's address",
      async () => {
        rejects = await hand(world.env, MARY, SEAN, garbage);
      },
    );

    Then("the message is kept for that mailbox", () => {
      expect(rejects).toEqual([]);
      expect(kept(world)).toEqual([["mbx-sean", garbage]]);
    });
  });

  Scenario(
    "Mail to a switched-off masked address is accepted and dropped",
    ({ Given, When, Then }) => {
      let world: World;
      let rejects: string[];

      Given("the receiving Worker, and a masked address a person has switched off", () => {
        world = receivingDb();
      });

      When("Cloudflare Email Routing hands it a message for that address", async () => {
        rejects = await hand(world.env, MARY, "quiet.otter.4821@rafters.studio");
      });

      Then("the message is accepted and nothing is kept", () => {
        expect(rejects).toEqual([]);
        expect(kept(world)).toEqual([]);
        expect(world.blobs.size).toBe(0);
      });
    },
  );

  Scenario("Mail for no one is refused", ({ Given, When, Then }) => {
    let world: World;
    let rejects: string[];

    Given("the receiving Worker with the seed directory, where the domain has no catch-all", () => {
      world = receivingDb();
    });

    When(
      "Cloudflare Email Routing hands it a message for an address the directory does not hold",
      async () => {
        rejects = await hand(world.env, MARY, "nobody@rafters.studio");
      },
    );

    Then('the Worker refuses it with "No such user here", and nothing is kept', () => {
      expect(rejects).toEqual(["No such user here"]);
      expect(kept(world)).toEqual([]);
      expect(world.blobs.size).toBe(0);
    });
  });

  Scenario(
    "An operator writing the directory by SQL cannot break its rules",
    ({ Given, When, Then }) => {
      let db: ReturnType<typeof receivingTables>["db"];
      let inserts: (() => void)[];

      Given("the receiving migration applied", () => {
        ({ db } = receivingTables());
        db.exec("INSERT INTO mailboxes (id) VALUES ('mbx-sean');");
      });

      When(
        "the operator inserts a domain with no postmaster, and an address with a shown form and no label",
        () => {
          inserts = [
            () => db.exec("INSERT INTO domains (name) VALUES ('example.org');"),
            () =>
              db.exec(
                "INSERT INTO addresses (local, domain, mailbox, mask_shown, mask_created_at) VALUES ('quietotter4821', 'rafters.studio', 'mbx-sean', 'quiet.otter.4821', '2026-03-01T09:00:00.000Z');",
              ),
          ];
          // The domain the address names is written rightly, so only the missing label can refuse it.
          db.exec("INSERT INTO domains (name, postmaster) VALUES ('rafters.studio', 'mbx-sean');");
        },
      );

      Then("both inserts are refused", () => {
        expect(inserts[0]).toThrow("NOT NULL constraint failed: domains.postmaster");
        expect(inserts[1]).toThrow("CHECK constraint failed");
      });
    },
  );

  Scenario(
    "Receiving announces new mail to the mailbox it accepted for",
    ({ Given, When, Then }) => {
      let world: World;
      let bound: ReturnType<World["mailboxes"]>;

      Given("the receiving Worker with the mailbox object bound", () => {
        world = receivingDb();
        bound = world.mailboxes();
      });

      When("the provider hands it a message accepted for a mailbox", async () => {
        await hand({ ...world.env, IMAP_MAILBOX: bound.ns }, MARY, "support@rafters.studio");
      });

      Then("that mailbox is told", () => {
        expect(kept(world)).toEqual([["mbx-support", PLAIN]]);
        expect(bound.pinged).toEqual(["mbx-support"]);
      });
    },
  );
});
