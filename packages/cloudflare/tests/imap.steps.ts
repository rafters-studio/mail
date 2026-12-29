// What a mail app sees of mail's IMAP on Cloudflare (imap.feature): the real session and mailbox
// objects wired together on node:sqlite behind their structural types (imap-world.ts), and, for a
// message at the provider's limit, the same objects in a child process with a bounded heap.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";
import { imapWorker, type NamespaceOf, type SessionStub } from "../src/index.ts";
import { clock } from "./clock.ts";
import { idAt, mail, UpgradeResponse, world } from "./imap-world.ts";

// A 25 MiB message read in a child process takes seconds, and sampling its peak the longest.
vi.setConfig({ testTimeout: 120_000 });

const T = 0x019cafbf0000 + 600_000 + 1000;
const LOGIN = 'a LOGIN sean@rafters.studio "correct horse"\r\n';
const MIB = 1024 * 1024;

type World = ReturnType<typeof world>;
type Connection = Awaited<ReturnType<World["connect"]>>;

/** One frame from a mail app, and what its session sent back for it. */
async function say(c: Connection, text: string): Promise<string> {
  const from = c.server.text().length;
  await c.frame(text);
  return c.server.text().slice(from);
}

/** A connection past LOGIN, and past SELECT and IDLE when asked. */
async function app(w: World, then: "logged-in" | "selected" | "idling"): Promise<Connection> {
  const c = await w.connect();
  await c.frame(LOGIN);
  if (then === "logged-in") return c;
  await c.frame("b SELECT INBOX\r\n");
  if (then === "idling") await c.frame("c IDLE\r\n");
  await w.mailboxState.settled();
  return c;
}

/** Time passes, and the mailbox's alarm runs if it has come due. */
async function pass(w: World, ms: number): Promise<void> {
  clock.advance(ms);
  const { at } = w.mailboxState.alarm;
  if (at !== null && at <= clock.now()) await w.mailbox().alarm();
  await w.mailboxState.settled();
}

/** The mail app marks these messages deleted and expunges them. */
async function expunge(w: World, c: Connection, set: string): Promise<void> {
  await c.frame(`x STORE ${set} +FLAGS.SILENT (\\Deleted)\r\n`);
  await c.frame("y EXPUNGE\r\n");
  await w.mailboxState.settled();
}

/** How many delivery rows D1 still holds. */
const deliveries = (w: World): number =>
  Number(w.db.prepare("SELECT COUNT(*) AS n FROM deliveries").get()?.["n"]);

/** The Message-IDs a mail app reads for every message it holds. */
async function messageIds(c: Connection): Promise<string[]> {
  const reply = await say(c, "m FETCH 1:* (BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])\r\n");
  return [...reply.matchAll(/Message-ID: <([^>]+)>/g)].map((m) => String(m[1]));
}

/** A script of this folder in a child process with the given flags: what it printed, parsed. */
async function child<T>(schema: z.ZodType<T>, flag: string, script: string, ...args: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, [
    flag,
    new URL(script, import.meta.url).pathname,
    ...args,
  ]);
  return schema.parse(JSON.parse(stdout));
}

const pulled = z.object({
  selected: z.string(),
  held: z.array(z.string()),
  fetched: z.array(z.object({ shape: z.string(), completed: z.boolean(), same: z.boolean() })),
});
const heapFetch = z.object({
  total: z.number(),
  results: z.array(
    z.object({
      item: z.string(),
      completed: z.boolean(),
      size: z.number(),
      leading: z.boolean(),
      part: z.boolean(),
    }),
  ),
});
const heapPeak = z.object({
  item: z.string(),
  peak: z.number(),
  completed: z.boolean(),
  size: z.number(),
  same: z.boolean(),
});

const FEATURE = await loadFeature(new URL("./imap.feature", import.meta.url).pathname);

describeFeature(FEATURE, ({ BeforeEachScenario, AfterEachScenario, Scenario }) => {
  // Scenario 22 reads the mailbox scenario 20 filled, in the same child process.
  let hostile: z.output<typeof pulled>;

  BeforeEachScenario(() => {
    vi.stubGlobal("Response", UpgradeResponse);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  AfterEachScenario(() => {
    clock.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  Scenario("New mail reaches every mail app, however it arrives", ({ Given, When, Then }) => {
    let w: World;
    let idler: Connection;
    let second: Connection;
    let from: number;
    const gone = idAt(T + 7000, 5);

    Given(
      "a person's INBOX open in one mail app in IDLE, and a second mail app logged in to the same mailbox",
      async () => {
        w = world();
        idler = await app(w, "idling");
        second = await app(w, "logged-in");
        from = idler.server.text().length;
      },
    );

    When(
      "deliveries arrive out of order, close together, and one whose bytes are gone",
      async () => {
        // Out of order: the later id commits and is pulled before the earlier one.
        w.deliver(idAt(T + 5000, 2), mail("later@x"));
        await w.mailbox().ping();
        w.deliver(idAt(T, 1), mail("earlier@x"));
        await w.mailbox().ping();
        // Close together: the second commits while the first pull is still running.
        w.deliver(idAt(T + 6000, 3), mail("first@x"));
        const first = w.mailbox().ping();
        w.deliver(idAt(T + 6001, 4), mail("second@x"));
        await Promise.all([first, w.mailbox().ping()]);
        w.deliver(gone, null);
        await w.mailbox().ping();
        await w.mailboxState.settled();
      },
    );

    Then(
      "both apps are told of every delivery that can be read, each once, and none is lost",
      async () => {
        const ids = ["earlier@x", "first@x", "later@x", "second@x"];
        const told = [
          ...idler.server
            .text()
            .slice(from)
            .matchAll(/\* (\d+) EXISTS/g),
        ].map((m) => Number(m[1]));
        // Each count is greater than the last, so no delivery was told twice.
        expect(told).toEqual([...new Set(told)].toSorted((a, b) => a - b));
        expect(told.at(-1)).toBe(4);
        await idler.frame("DONE\r\n");
        expect((await messageIds(idler)).toSorted()).toEqual(ids);
        expect(await say(second, "b SELECT INBOX\r\n")).toContain("* 4 EXISTS");
        expect((await messageIds(second)).toSorted()).toEqual(ids);
        expect(
          [...w.mailboxState.mem.sql.exec("SELECT delivery FROM skipped")].map(
            (r) => r["delivery"],
          ),
        ).toEqual([gone]);
      },
    );
  });

  Scenario("One mail app's changes reach the others", ({ Given, When, Then }) => {
    let w: World;
    let idler: Connection;
    let other: Connection;
    let from: number;
    let answers: string[];

    Given("a person's INBOX open in two mail apps, one in IDLE", async () => {
      w = world();
      w.deliver(idAt(T, 1), mail("one@x"));
      idler = await app(w, "idling");
      other = await app(w, "selected");
      from = idler.server.text().length;
    });

    When("the other changes a flag and expunges a message", async () => {
      // No tell has been waited for: each answer is back while the mailbox still owes the idler.
      answers = [
        await say(other, "d STORE 1 +FLAGS (\\Deleted)\r\n"),
        await say(other, "e EXPUNGE\r\n"),
      ];
    });

    Then(
      "the idling app is told of both, and the app that made them is not kept waiting",
      async () => {
        expect(answers).toEqual([
          "* 1 FETCH (FLAGS (\\Deleted))\r\nd OK STORE completed\r\n",
          "* 1 EXPUNGE\r\ne OK EXPUNGE completed\r\n",
        ]);
        await w.mailboxState.settled();
        expect(idler.server.text().slice(from)).toBe(
          "* 1 FETCH (FLAGS (\\Deleted))\r\n* 1 EXPUNGE\r\n",
        );
      },
    );
  });

  Scenario(
    "A mail app not yet told of an expunge still reads the message",
    ({ Given, When, Then }) => {
      let w: World;
      let one: Connection;
      let other: Connection;
      let fetched: string;

      Given("two mail apps with the same INBOX selected", async () => {
        w = world();
        w.deliver(idAt(T, 1), mail("kept@x", "still here"));
        one = await app(w, "selected");
        other = await app(w, "selected");
      });

      When("one expunges a message, and the other, not yet told, fetches it", async () => {
        await one.frame("d STORE 1 +FLAGS.SILENT (\\Deleted)\r\ne EXPUNGE\r\n");
        await w.mailboxState.settled();
        fetched = await say(other, "d FETCH 1 (BODY.PEEK[TEXT])\r\n");
      });

      Then(
        "the fetch answers with the message, and a fresh SELECT no longer shows it",
        async () => {
          expect(fetched).toBe(
            "* 1 FETCH (BODY[TEXT] {12}\r\nstill here\r\n)\r\nd OK FETCH completed\r\n",
          );
          expect(await say(other, "e SELECT INBOX\r\n")).toContain("* 0 EXISTS");
        },
      );
    },
  );

  Scenario(
    "A mail app's conversation continues after its connection's object is evicted",
    ({ Given, When, Then }) => {
      const body = Uint8Array.from({ length: 25 * MIB }, (_, i) => 65 + (i % 26));
      let w: World;
      let c: Connection;
      let partway: string;
      let known: string;
      let noop: string;
      let heard: string;

      Given("a mail app connected through the IMAP Worker, with INBOX selected", async () => {
        w = world();
        w.deliver(idAt(T, 1), mail("one@x"));
        w.deliver(idAt(T + 1, 2), mail("two@x"));
        w.deliver(idAt(T + 2, 3), mail("big@x", new TextDecoder().decode(body)));
        c = await app(w, "selected");
      });

      When(
        "the session object is evicted partway through a command, after another app expunged a message, and while idling",
        async () => {
          // Partway through a command: the first half is saved, with nothing to answer yet.
          await c.frame("d FETCH 1 (U");
          c.evict();
          partway = await say(c, "ID)\r\n");

          // After another app expunged: the tell reaches a new instance, which must keep its client's view.
          c.evict();
          const other = await app(w, "selected");
          await other.frame("d STORE 1 +FLAGS.SILENT (\\Deleted)\r\ne EXPUNGE\r\n");
          await w.mailboxState.settled();
          known = await say(c, "e FETCH 1 (UID)\r\n");
          noop = await say(c, "f NOOP\r\n");

          // While idling: mail arrives for an object that is not in memory.
          await c.frame("g IDLE\r\n");
          c.evict();
          const from = c.server.text().length;
          w.deliver(idAt(T + 3, 4), mail("four@x"));
          await w.mailbox().ping();
          await w.mailboxState.settled();
          heard = c.server.text().slice(from);
          await c.frame("DONE\r\n");

          c.server.frames.length = 0;
          await c.frame("h UID FETCH 3 (BODY.PEEK[])\r\n");
        },
      );

      Then(
        "the app sees the same UIDs it knew, is told of the expunge, hears mail that arrived while it was evicted, and a 25 MiB reply arrives in order",
        () => {
          expect(partway).toBe("* 1 FETCH (UID 1)\r\nd OK FETCH completed\r\n");
          expect(known).toBe("* 1 FETCH (UID 1)\r\ne OK FETCH completed\r\n");
          expect(noop).toBe("* 1 EXPUNGE\r\nf OK NOOP completed\r\n");
          expect(heard).toBe("* 3 EXISTS\r\n");
          const { frames } = c.server;
          expect(frames.length).toBeGreaterThan(25);
          expect(Math.max(...frames.map((frame) => frame.length))).toBeLessThanOrEqual(MIB);
          const reply = c.server.text();
          const start = reply.indexOf("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
          expect(reply.slice(start, start + 25 * MIB)).toBe(new TextDecoder().decode(body));
        },
      );
    },
  );

  Scenario(
    "A connection that never logs in writes nothing and is closed",
    ({ Given, When, Then }) => {
      let c: Connection;

      Given("a client connected through the IMAP Worker that has not logged in", async () => {
        clock.set(T);
        c = await world().connect();
        c.own.length = 0;
      });

      When("it sends 1,000 NOOPs, one to a frame, its object evicted after every 100", async () => {
        for (let i = 0; i < 10; i++) {
          const instance = c.evict();
          for (let j = 0; j < 100; j++) await c.frame("n NOOP\r\n", instance);
        }
      });

      Then("nothing is saved for it, and it is closed", async () => {
        expect(c.own.filter((entry) => entry === "write")).toEqual([]);
        expect(c.own.filter((entry) => entry === "send")).toHaveLength(1000);
        expect(c.server.closes).toEqual([]);
        // The alarm set at the greeting is what closes a connection that has not logged in.
        expect(c.state.alarm.at).toBe(T + 60_000);
        await c.evict().alarm();
        expect(c.server.text()).not.toContain("BYE");
        expect(c.server.closes).toEqual([1000]);
        expect(c.own.at(-1)).toBe("deleteAll");
      });
    },
  );

  Scenario("An idling mail app hears new mail", ({ Given, When, Then }) => {
    let w: World;
    let c: Connection;
    let from: number;

    Given(
      "a mail app logged in through the IMAP Worker, with INBOX selected and idling",
      async () => {
        w = world();
        c = await app(w, "idling");
        from = c.server.text().length;
      },
    );

    When("new mail reaches its mailbox", async () => {
      w.deliver(idAt(T, 1), mail("new@x"));
      await w.mailbox().ping();
      await w.mailboxState.settled();
    });

    Then("the app is told", () => {
      expect(c.server.text().slice(from)).toBe("* 1 EXISTS\r\n");
    });
  });

  Scenario("Only the bridge reaches an IMAP session", ({ Given, When, Then }) => {
    const reached: unknown[] = [];
    let env: { IMAP_SESSION: NamespaceOf<SessionStub>; BRIDGE_SECRET: string };
    let statuses: number[];

    Given("the Worker in front of the session objects, with its bridge secret set", () => {
      env = {
        BRIDGE_SECRET: "bridge-secret",
        IMAP_SESSION: {
          idFromName: () => "by-name",
          idFromString: () => "by-string",
          newUniqueId: () => `unique-${reached.length + 1}`,
          get: (id) => {
            reached.push(id);
            return {
              fetch: async () => new Response(null, { status: 200 }),
              changed: async () => true,
              revoked: async () => 0,
            };
          },
        },
      };
    });

    When(
      "a request arrives with a wrong secret, with no secret, and from the bridge with the secret",
      async () => {
        const { fetch } = imapWorker();
        const request = (authorization?: string) =>
          new Request("https://mail.example/imap", {
            headers: { upgrade: "websocket", ...(authorization ? { authorization } : {}) },
          });
        statuses = [
          (await fetch(request("Bearer wrong"), env)).status,
          (await fetch(request(), env)).status,
          (await fetch(request("Bearer bridge-secret"), env)).status,
        ];
      },
    );

    Then("only the bridge's request reaches a session", () => {
      expect(statuses).toEqual([401, 401, 200]);
      expect(reached).toEqual(["unique-1"]);
    });
  });

  Scenario("A hostile message does not stop a person's mailbox", ({ Given, When, Then }) => {
    Given(
      "a mailbox under a 128 MB heap holding a 25 MiB delivery of each hostile shape, and a good delivery after them",
      () => {
        // heap-pull.ts delivers them to the mailbox in its child process.
      },
    );

    When("a mail app logs in and selects INBOX", async () => {
      hostile = await child(pulled, "--max-old-space-size=128", "heap-pull.ts");
    });

    Then("the mailbox opens, and the good delivery is there", async () => {
      expect(hostile.selected).toContain("* 5 EXISTS\r\n");
      expect(hostile.selected).toContain("A2 OK [READ-WRITE] SELECT completed\r\n");
      expect(hostile.held).toEqual([0, 1, 2, 3, 4].map((n) => idAt(0x019cafbf0000 + n, n)));
    });
  });

  Scenario("A mail app opens a message at the provider's 25 MiB limit", ({ Given, When, Then }) => {
    const asked = ["BODYSTRUCTURE", "BODY.PEEK[HEADER]", "BODY.PEEK[2]", "BODY.PEEK[]<0.65536>"];
    let plain: z.output<typeof heapFetch>;
    let attachment: z.output<typeof heapFetch>;

    Given(
      "a mailbox under a 128 MB heap holding a 25 MiB message of plain text and one with a large attachment",
      () => {
        // heap-fetch.ts holds each in a mailbox of its own child process.
      },
    );

    When(
      "a mail app fetches the first whole, and the structure, header, a part and a partial range of the second",
      async () => {
        plain = await child(
          heapFetch,
          "--max-old-space-size=128",
          "heap-fetch.ts",
          "plain",
          "BODY[]",
        );
        attachment = await child(
          heapFetch,
          "--max-old-space-size=128",
          "heap-fetch.ts",
          "attachment",
          ...asked,
        );
      },
    );

    Then("every fetch is answered with the stored octets", () => {
      expect(plain.total).toBeGreaterThanOrEqual(25 * MIB);
      expect(plain.results).toEqual([
        { item: "BODY[]", completed: true, size: plain.total, leading: true, part: false },
      ]);
      expect(attachment.results.map((r) => [r.item, r.completed])).toEqual(
        asked.map((item) => [item, true]),
      );
      // The header and the partial are the message's own first octets.
      expect(attachment.results[1]).toMatchObject({ leading: true });
      expect(attachment.results[1]?.size).toBeGreaterThan(0);
      expect(attachment.results[3]).toMatchObject({ size: 65536, leading: true });
      // The part is the attachment's own range of the stored message, which is nearly all of it.
      expect(attachment.results[2]).toMatchObject({ part: true });
      expect(attachment.results[2]?.size).toBeGreaterThan(24 * MIB);
    });
  });

  Scenario("A mail app can read a hostile message at the limit", ({ Given, When, Then }) => {
    Given("the same mailbox holding 25 MiB messages of each hostile shape", () => {
      expect(hostile.held).toHaveLength(5);
    });

    When("a mail app fetches each whole", () => {
      // heap-pull.ts fetched each in the child process that holds the mailbox.
    });

    Then("every fetch is answered", () => {
      expect(hostile.fetched).toEqual(
        ["fields", "folded", "parts", "empty"].map((shape) => ({
          shape,
          completed: true,
          same: true,
        })),
      );
    });
  });

  Scenario("A fetch does not copy the message", ({ Given, When, Then }) => {
    const items = ["BODY.PEEK[]", "BODY.PEEK[2]", "BODY.PEEK[]<0.65536>"];
    const peaks: z.output<typeof heapPeak>[] = [];
    let octets: string;

    Given("a mailbox holding a 25 MiB message", () => {
      // heap-peak.ts holds a message with one large attachment, in its child process.
    });

    When("a mail app fetches it whole, by part and by partial range", async () => {
      for (const item of items) {
        peaks.push(await child(heapPeak, "--expose-gc", "heap-peak.ts", "attachment", item));
      }
      ({ stdout: octets } = await promisify(execFile)(process.execPath, [
        "--max-old-space-size=50",
        new URL("../../core/tests/heap-octets.ts", import.meta.url).pathname,
      ]));
    });

    Then(
      "every fetch is answered, and the heap and its ArrayBuffers together stay under 100 MB",
      () => {
        expect(peaks.map((p) => [p.item, p.completed, p.same])).toEqual(
          items.map((item) => [item, true, true]),
        );
        expect(peaks[0]?.size).toBeGreaterThanOrEqual(25 * MIB);
        expect(peaks[1]?.size).toBeGreaterThan(24 * MIB);
        for (const { item, peak } of peaks) expect(peak, item).toBeLessThan(100_000_000);
        // What is not a view is written as octets without one element per byte (FR-MAIL-046-c4):
        // 25 MiB of text became its octets in a heap of twice its size.
        expect(octets).toBe("equal\n");
      },
    );
  });

  Scenario(
    "A message storage fails to give reaches the person once storage gives it",
    ({ Given, When, Then }) => {
      const slow = idAt(T, 1);
      let w: World;
      let c: Connection;
      let told: string[];

      Given("a person's INBOX open in a mail app in IDLE", async () => {
        w = world();
        c = await app(w, "idling");
      });

      When(
        "a message arrives whose bytes storage first refuses and then breaks off giving, mail from an hour later arrives meanwhile, and storage then works",
        async () => {
          let storage: "refuses" | "breaks off" | "works" = "refuses";
          const get = w.r2.get;
          w.r2.get = async (key) => {
            if (key !== `blob/${slow}` || storage === "works") return get(key);
            if (storage === "refuses") throw new Error("R2 refused");
            return { arrayBuffer: () => Promise.reject(new Error("R2 broke off")) };
          };
          /** One pull, and what the idling app heard from it. */
          const pull = async (): Promise<string> => {
            const from = c.server.text().length;
            await w.mailbox().ping();
            await w.mailboxState.settled();
            return c.server.text().slice(from);
          };
          w.deliver(slow, mail("slow@x"));
          // Its own receipt time, apart from the later mail's and from its Date header.
          w.db
            .prepare("UPDATE deliveries SET received_at = ? WHERE id = ?")
            .run("2026-03-02T16:00:00.000Z", slow);
          told = [await pull()];
          storage = "breaks off";
          w.deliver(idAt(T + 3_600_000, 2), mail("later@x"));
          told.push(await pull());
          storage = "works";
          told.push(await pull(), await pull());
        },
      );

      Then(
        "the app is told of the later mail while storage is failing, is told of the message once storage gives it, and is told of nothing more by another pull",
        async () => {
          expect(told).toEqual(["", "* 1 EXISTS\r\n", "* 2 EXISTS\r\n", ""]);
          await c.frame("DONE\r\n");
          expect(await messageIds(c)).toEqual(["later@x", "slow@x"]);
          expect(await say(c, "d FETCH 2 (INTERNALDATE)\r\n")).toContain(
            'INTERNALDATE "02-Mar-2026 16:00:00 +0000"',
          );
        },
      );
    },
  );

  Scenario(
    "A message a person un-deletes survives another app closing the mailbox",
    ({ Given, When, Then }) => {
      let w: World;
      let first: Connection;
      let second: Connection;
      let closed: string;

      Given(
        "a person's INBOX open in two mail apps, and a message the person marked deleted in the first",
        async () => {
          w = world();
          w.deliver(idAt(T, 1), mail("kept@x", "still here"));
          first = await app(w, "selected");
          await first.frame("d STORE 1 +FLAGS.SILENT (\\Deleted)\r\n");
          second = await app(w, "selected");
        },
      );

      When(
        "they take the mark off in the second, and the first closes the mailbox without having heard of it",
        async () => {
          await second.frame("d STORE 1 -FLAGS.SILENT (\\Deleted)\r\n");
          closed = await say(first, "e CLOSE\r\n");
          await w.mailboxState.settled();
        },
      );

      Then(
        "a fresh SELECT shows the message, and it can still be read once the erase window has passed",
        async () => {
          expect(closed).toBe("e OK CLOSE completed\r\n");
          const fresh = await app(w, "logged-in");
          expect(await say(fresh, "b SELECT INBOX\r\n")).toContain("* 1 EXISTS");
          await pass(w, 36 * 60_000);
          expect(await say(fresh, "f FETCH 1 (BODY.PEEK[TEXT])\r\n")).toBe(
            "* 1 FETCH (BODY[TEXT] {12}\r\nstill here\r\n)\r\nf OK FETCH completed\r\n",
          );
        },
      );
    },
  );

  Scenario(
    "A flag set in one mail app survives a change in another that has not heard of it",
    ({ Given, When, Then }) => {
      let w: World;
      let first: Connection;
      let second: Connection;

      Given("a person's INBOX open in two mail apps, with one message", async () => {
        w = world();
        w.deliver(idAt(T, 1), mail("one@x"));
        first = await app(w, "selected");
        second = await app(w, "selected");
      });

      When(
        "they flag it in the first, and in the second, which has not heard, open it and mark it answered",
        async () => {
          // By sequence number, which reports nothing, so the second never hears of the flag first.
          await first.frame("d STORE 1 +FLAGS.SILENT (\\Flagged)\r\n");
          await second.frame("d FETCH 1 (BODY[])\r\n");
          await second.frame("e STORE 1 +FLAGS.SILENT (\\Answered)\r\n");
          await w.mailboxState.settled();
        },
      );

      Then("both apps, once told, show it flagged, read and answered", async () => {
        for (const c of [first, second]) {
          await c.frame("n NOOP\r\n");
          expect(await say(c, "f FETCH 1 (FLAGS)\r\n")).toBe(
            "* 1 FETCH (FLAGS (\\Flagged \\Seen \\Answered))\r\nf OK FETCH completed\r\n",
          );
        }
      });
    },
  );

  Scenario(
    "A message a person un-deletes stays un-deleted when the other app opens it",
    ({ Given, When, Then }) => {
      let w: World;
      let first: Connection;
      let closed: string;

      Given(
        "a person's INBOX open in two mail apps, with a message marked deleted in the first and un-deleted in the second",
        async () => {
          w = world();
          w.deliver(idAt(T, 1), mail("kept@x"));
          first = await app(w, "selected");
          await first.frame("d STORE 1 +FLAGS.SILENT (\\Deleted)\r\n");
          const second = await app(w, "selected");
          await second.frame("d STORE 1 -FLAGS.SILENT (\\Deleted)\r\n");
          await w.mailboxState.settled();
        },
      );

      When(
        "the first, which has not heard, opens the message and then closes the mailbox",
        async () => {
          await first.frame("e FETCH 1 (BODY[])\r\n");
          closed = await say(first, "f CLOSE\r\n");
          await w.mailboxState.settled();
        },
      );

      Then("a fresh SELECT shows the message, and it is not marked deleted", async () => {
        expect(closed).toBe("f OK CLOSE completed\r\n");
        const fresh = await app(w, "logged-in");
        expect(await say(fresh, "b SELECT INBOX\r\n")).toContain("* 1 EXISTS");
        expect(await say(fresh, "g FETCH 1 (FLAGS)\r\n")).toBe(
          "* 1 FETCH (FLAGS (\\Seen))\r\ng OK FETCH completed\r\n",
        );
      });
    },
  );

  Scenario(
    "Different mail under one Message-ID reaches the person, and a copy of the same mail does not",
    ({ Given, When, Then }) => {
      let w: World;
      let c: Connection;

      Given("a person's INBOX holding a message", async () => {
        clock.set(T);
        w = world();
        w.deliver(idAt(T, 1), mail("one@x", "the first"));
        c = await app(w, "selected");
      });

      When(
        "a second message arrives with the same Message-ID and another Date, and then a mailing-list copy of the first",
        async () => {
          w.deliver(idAt(T + 1, 2), mail("one@x", "the second", "Tue, 3 Mar 2026 09:00:00 +0000"));
          w.deliver(idAt(T + 2, 3), mail("one@x", "the first\r\n-- \r\nthe list"));
          await w.mailbox().ping();
          await pass(w, 0);
        },
      );

      Then("the person sees both messages once each, and nothing is kept of the copy", async () => {
        await c.frame("n NOOP\r\n");
        const read = await say(c, "f FETCH 1:* (BODY.PEEK[TEXT])\r\n");
        expect([...read.matchAll(/\{\d+\}\r\n(.*)\r\n/g)].map((m) => m[1])).toEqual([
          "the first",
          "the second",
        ]);
        expect([w.blobs.size, deliveries(w)]).toEqual([2, 2]);
      });
    },
  );

  Scenario(
    "A message a person deletes is erased after the window and does not come back",
    ({ Given, When, Then }) => {
      let w: World;
      let first: Connection;
      let second: Connection;

      Given(
        "a mailbox holding three messages, and a second mail app with them in its view and not yet told of any change",
        async () => {
          clock.set(T);
          w = world();
          for (const n of [1, 3]) w.deliver(idAt(T + n, n), mail(`${n}@x`));
          w.deliver(idAt(T + 2, 2), mail());
          first = await app(w, "selected");
          second = await app(w, "selected");
        },
      );

      When(
        "the person expunges two of them in their mail app, and the window passes on the mailbox's clock",
        async () => {
          await expunge(w, first, "1:2");
          expect(w.blobs.size).toBe(3);
          await pass(w, 36 * 60_000);
        },
      );

      Then(
        "their bytes and rows are gone, the second app's FETCH of one is answered with a tagged NO and its connection stays open, and delivering either again does not bring it back",
        async () => {
          expect([w.blobs.size, deliveries(w)]).toEqual([1, 1]);
          expect(await say(second, "f FETCH 1 (BODY.PEEK[])\r\n")).toBe(
            "f NO requested messages no longer exist\r\n",
          );
          // One comes back by another road, in other bytes, and the one with no Message-ID in the same.
          w.deliver(idAt(clock.now(), 11), mail("1@x", "again"));
          const [same, again] = [`blob/${idAt(T + 2, 2)}`, idAt(clock.now(), 12)];
          w.deliver(again, null);
          w.blobs.set(same, mail());
          w.db.prepare("UPDATE deliveries SET blob = ? WHERE id = ?").run(same, again);
          await w.mailbox().ping();
          await pass(w, 0);
          expect([w.blobs.size, deliveries(w)]).toEqual([1, 1]);
          await second.frame("g NOOP\r\n");
          expect(await messageIds(second)).toEqual(["3@x"]);
        },
      );
    },
  );

  Scenario(
    "A retention rule keeps a deleted message's bytes until it ends",
    ({ Given, When, Then }) => {
      const DAY = 86_400_000;
      let w: World;
      let c: Connection;

      Given("a mailbox with a retention rule that ends after the window", async () => {
        clock.set(T);
        w = world();
        w.deliver(idAt(T, 1), mail("one@x"));
        await w.mailbox().setRetention(T + DAY);
        c = await app(w, "selected");
      });

      When(
        "the person expunges a message, and the window passes on the mailbox's clock",
        async () => {
          await expunge(w, c, "1");
          await pass(w, 36 * 60_000);
        },
      );

      Then(
        "a fresh SELECT does not show the message, its bytes are still stored, and they are erased when the rule ends",
        async () => {
          expect(await say(c, "d SELECT INBOX\r\n")).toContain("* 0 EXISTS\r\n");
          expect([w.blobs.size, deliveries(w)]).toEqual([1, 1]);
          await pass(w, DAY);
          expect([w.blobs.size, deliveries(w)]).toEqual([0, 0]);
        },
      );
    },
  );

  Scenario("A silent session is logged out, and an idling one is not", ({ Given, When, Then }) => {
    let silent: Connection;
    let idler: Connection;

    Given("a mail app's session past LOGIN, and another mail app's session in IDLE", async () => {
      clock.set(T);
      const w = world();
      silent = await app(w, "logged-in");
      idler = await app(w, "idling");
      clock.advance(60_000);
      await silent.frame("n NOOP\r\n");
      expect(idler.state.alarm.at).toBeNull();
    });

    When("30 minutes pass on the sessions' clock with no command from either", async () => {
      clock.advance(30 * 60_000);
      expect(silent.state.alarm.at).toBe(clock.now());
      // One already due when IDLE began can still run.
      for (const { object } of [silent, idler]) await object.alarm();
    });

    Then("the first is sent BYE and closed, and the idling session stays open", () => {
      expect(silent.server.text()).toMatch(/\* BYE Autologout\r\n$/);
      expect(silent.server.closes).toEqual([1000]);
      expect(idler.server.closes).toEqual([]);
    });
  });
});
