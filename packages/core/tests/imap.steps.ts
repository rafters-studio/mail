// What a mail app does over IMAP (imap.feature), against createImapSession and the goldens of
// research 01a19b9a, which were checked against a real client, Python's imaplib, and one written from
// RFC 3501.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { type Entry, golden, record, scriptOf } from "./imap/record.ts";

const runs = new Map<string, Promise<[Entry[], Entry[]]>>();

/** A golden's session driven whole and one byte at a time, each run once per golden. */
function driven(name: string): Promise<[Entry[], Entry[]]> {
  const known = runs.get(name);
  if (known !== undefined) return known;
  const script = scriptOf(golden(name));
  const run = Promise.all([record(script), record(script, true)]);
  runs.set(name, run);
  return run;
}

/** Every response of a golden's session, whole and one byte at a time, equal to the golden's. */
async function matches(name: string): Promise<void> {
  const entries = golden(name);
  const [whole, bytewise] = await driven(name);
  expect(whole).toEqual(entries);
  expect(bytewise).toEqual(entries);
}

const FEATURE = await loadFeature(new URL("./imap.feature", import.meta.url).pathname);

describeFeature(FEATURE, ({ Scenario }) => {
  Scenario(
    "A mail app works through a whole session, however its bytes arrive",
    ({ Given, When, Then }) => {
      const names = ["transcript", "headers", "vanish", "renumbered"];

      Given(
        "mail's IMAP session, and the client steps of the transcript, headers, vanish and renumbered goldens",
        () => {
          for (const name of names) expect(golden(name).length).toBeGreaterThan(1);
        },
      );

      When(
        "a mail app logs in, lists and opens mailboxes, reads, flags, searches and deletes messages and waits for new mail, sending each step once whole and once one byte at a time",
        async () => {
          for (const name of names) await driven(name);
        },
      );

      Then("every response equals the golden, byte for byte", async () => {
        for (const name of names) await matches(name);
      });
    },
  );

  Scenario(
    "Someone guessing a password is cut off at the third failure",
    ({ Given, When, Then }) => {
      Given("mail's IMAP session, and the client steps of the lockout golden", () => {
        expect(golden("lockout").length).toBeGreaterThan(1);
      });

      When("a client sends each step", async () => {
        await driven("lockout");
      });

      Then(
        "every response equals the golden, and the third failed login ends the session",
        async () => {
          await matches("lockout");
        },
      );
    },
  );

  Scenario(
    "A mail app that sends malformed commands is told why, and the session carries on",
    ({ Given, When, Then }) => {
      Given("mail's IMAP session, and the client steps of the malformed golden", () => {
        expect(golden("malformed").length).toBeGreaterThan(1);
      });

      When("a mail app sends each step", async () => {
        await driven("malformed");
      });

      Then(
        "each malformed command is answered with its reason, and the command after it is read and answered",
        async () => {
          await matches("malformed");
        },
      );
    },
  );

  Scenario("A client that floods the session is disconnected", ({ Given, When, Then }) => {
    const names = ["toobig", "longline", "idlelong"];

    Given(
      "mail's IMAP session, and the client steps of the toobig, longline and idlelong goldens",
      () => {
        for (const name of names) expect(golden(name).length).toBeGreaterThan(1);
      },
    );

    When("a client sends each step", async () => {
      for (const name of names) await driven(name);
    });

    Then("the session ends, its last response naming why", async () => {
      // record throws when a session it drove did not close.
      for (const name of names) await matches(name);
    });
  });
});
