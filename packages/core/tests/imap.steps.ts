// What a mail app does over IMAP (imap.feature), against createImapSession and the goldens of
// research 01a19b9a, which were checked against a real client, Python's imaplib.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { type Entry, golden, record, scriptOf } from "./imap/record.ts";

/**
 * The name a scenario gives the step an entry begins: its tag, "DONE", "the change <name>", or
 * null for an entry that carries on the step before it (a literal's octets, a line inside IDLE).
 */
function label(entry: Entry, index: number): string | null {
  if (index === 0) return "greeting";
  if (entry.change !== undefined) return `the change ${entry.change}`;
  if (entry.client === "DONE\r\n") return "DONE";
  return /^([A-Z]\d+)[ (]/.exec(entry.client)?.[1] ?? null;
}

/** A step of a scenario: one label, or a range of them, both ends included. */
type Pick = string | [string, string];

/** The entry indices the scenario's steps name; every label must name a step of the golden. */
function chosen(entries: Entry[], picks: Pick[] | "all"): number[] {
  const all: { label: string; at: number[] }[] = [];
  for (const [i, entry] of entries.entries()) {
    const name = label(entry, i);
    if (name !== null) all.push({ label: name, at: [i] });
    else all.at(-1)?.at.push(i);
  }
  if (picks === "all") return all.flatMap((s) => s.at);
  const place = (name: string): number => {
    const i = all.findIndex((s) => s.label === name);
    if (i === -1) throw new Error(`no step ${name}`);
    return i;
  };
  return picks.flatMap((p) => {
    const [from, to] = typeof p === "string" ? [p, p] : p;
    return all.slice(place(from), place(to) + 1).flatMap((s) => s.at);
  });
}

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

/** The named steps' responses, whole and one byte at a time, each equal to the golden's. */
async function matches(name: string, picks: Pick[] | "all"): Promise<Entry[]> {
  const entries = golden(name);
  const at = chosen(entries, picks);
  expect(at.length).toBeGreaterThan(0);
  const [whole, bytewise] = await driven(name);
  const want = at.flatMap((i) => entries[i] ?? []);
  expect(at.map((i) => whole[i])).toEqual(want);
  expect(at.map((i) => bytewise[i])).toEqual(want);
  return want;
}

/** The step that answered a tag, by its tagged line. */
const answered = (entries: Entry[], tag: string): string =>
  entries.find((e) => e.server.includes(`${tag} `))?.server ?? "";

const FEATURE = await loadFeature(new URL("./imap.feature", import.meta.url).pathname);

describeFeature(FEATURE, ({ Scenario }) => {
  Scenario(
    "A mail app works through a whole session, however its bytes arrive",
    ({ Given, When, Then }) => {
      const names = ["transcript", "headers", "vanish"];

      Given(
        "mail's IMAP session, and the client steps of the transcript, headers and vanish goldens",
        () => {
          for (const name of names) expect(golden(name).length).toBeGreaterThan(1);
        },
      );

      When("a mail app sends each step, once whole and once one byte at a time", async () => {
        for (const name of names) await driven(name);
      });

      Then("every response equals the golden, byte for byte", async () => {
        for (const name of names) await matches(name, "all");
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
          const entries = await matches("lockout", "all");
          expect(answered(entries, "B3")).toContain("* BYE");
          // The session reads nothing after it ended.
          expect(entries.at(-1)?.server).toBe("");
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
          await matches("malformed", "all");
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
      const last = async (name: string) => (await matches(name, "all")).at(-1)?.server;
      expect(await last("toobig")).toBe("* BYE literal too large\r\n");
      expect(await last("longline")).toBe("* BYE line too long\r\n");
      expect(await last("idlelong")).toBe("* BYE line too long\r\n");
    });
  });

  Scenario("A mail app lists, opens and closes its mailboxes", ({ Given, When, Then }) => {
    Given("a mail app logged in to an account", async () => {
      await matches("transcript", [["A6", "A7"]]);
    });

    When(
      "it lists mailboxes, asks a mailbox's status, selects one, examines one, and closes them",
      async () => {
        await driven("transcript");
      },
    );

    Then(
      "every response equals the transcript golden, and a mailbox opened read-only refuses changes",
      async () => {
        await matches("transcript", [
          ["A8", "A15"],
          ["A20", "A21"],
          ["A26", "A27"],
        ]);
        await matches("transcript", [["A79", "A83"]]);
        const refused = await matches("transcript", [["A23", "A25"]]);
        for (const entry of refused) expect(entry.server).toContain("NO [READ-ONLY]");
      },
    );
  });

  Scenario(
    "A mail app is told of another client's changes only where IMAP allows",
    ({ Given, When, Then }) => {
      Given(
        "a mail app with INBOX selected, and another client that sets a flag and expunges a message",
        async () => {
          await matches("transcript", ["the change flag-2", "the change expunge-6"]);
        },
      );

      When("the app fetches by sequence number, and then sends NOOP", async () => {
        await driven("transcript");
      });

      Then(
        "the FETCH reports none of the other client's changes, and the NOOP reports them",
        async () => {
          const [flagged] = await matches("transcript", ["A65"]);
          expect(flagged?.server).toContain("$Other");
          const [fetch, noop] = await matches("transcript", [["A71", "A72"]]);
          expect(fetch?.server).toBe("A71 NO requested messages no longer exist\r\n");
          expect(noop?.server).toBe("* 4 EXPUNGE\r\nA72 OK NOOP completed\r\n");
        },
      );
    },
  );

  Scenario("A mail app reads each message's structure and octets", ({ Given, When, Then }) => {
    Given("a mail app with INBOX selected, holding the six writer goldens", async () => {
      const [selected] = await matches("transcript", ["A27"]);
      expect(selected?.server).toContain("* 6 EXISTS");
    });

    When(
      "it fetches each message's envelope, structure, header, parts and partial ranges",
      async () => {
        await driven("transcript");
        await driven("headers");
      },
    );

    Then("every response equals the transcript and headers goldens, byte for byte", async () => {
      await matches("transcript", [["A28", "A40"]]);
      await matches("headers", "all");
    });
  });

  Scenario("A mail app sets, adds and removes flags", ({ Given, When, Then }) => {
    Given("a mail app with INBOX selected read-write", async () => {
      const [selected] = await matches("transcript", ["A27"]);
      expect(selected?.server).toContain("[READ-WRITE]");
    });

    When("it sets, adds and removes flags on its messages", async () => {
      await matches("transcript", [["A41", "A47"]]);
    });

    Then("each message reads back with exactly the flags it was left with", async () => {
      // The searches by flag that follow read every message's flags back.
      await matches("transcript", [["A49", "A59"]]);
    });
  });

  Scenario("A mail app searches its mailbox", ({ Given, When, Then }) => {
    Given("a mail app with INBOX selected, its messages carrying different flags", async () => {
      await matches("transcript", [["A41", "A47"]]);
    });

    When("it searches by flag, by UID range and by combinations of them", async () => {
      await driven("transcript");
    });

    Then("each search answers its matches in ascending order", async () => {
      const searches = await matches("transcript", [["A49", "A63"]]);
      for (const { server } of searches) {
        const found = (/^\* SEARCH(.*)\r\n/.exec(server)?.[1] ?? "")
          .split(" ")
          .slice(1)
          .map(Number);
        expect(found).toEqual(found.toSorted((a, b) => a - b));
      }
    });
  });

  Scenario("A mail app deletes messages for good", ({ Given, When, Then }) => {
    Given("a mail app with INBOX selected, and two messages marked deleted", async () => {
      await matches("transcript", ["A66"]);
    });

    When("it expunges one by UID and then expunges", async () => {
      await driven("transcript");
    });

    Then(
      "each expunge is reported, and the mailbox's status counts the messages that remain",
      async () => {
        const [byUid, all, status] = await matches("transcript", [["A67", "A69"]]);
        expect(byUid?.server).toContain("* 4 EXPUNGE");
        expect(all?.server).toContain("* 4 EXPUNGE");
        expect(status?.server).toContain("MESSAGES 4");
      },
    );
  });

  Scenario("A mail app waits for new mail", ({ Given, When, Then }) => {
    Given("a mail app with INBOX selected", async () => {
      await matches("transcript", ["A72"]);
    });

    When("it sends IDLE, the mailbox changes while it idles, and it sends DONE", async () => {
      await driven("transcript");
    });

    Then("the change is reported as soon as it happens, and DONE ends the wait", async () => {
      const [idle, change, done] = await matches("transcript", [["A73", "DONE"]]);
      expect(idle?.server).toBe("+ idling\r\n");
      expect(change?.server).toContain("EXISTS");
      expect(done?.server).toBe("A73 OK IDLE terminated\r\n");
    });
  });
});
