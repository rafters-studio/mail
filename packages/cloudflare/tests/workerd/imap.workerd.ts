// What a mail app sees of mail's IMAP on Cloudflare (imap.feature), on local workerd: the real session
// and mailbox objects behind the real IMAP Worker, reached over a WebSocket as the bridge reaches them.
// workerd runs with a 128 MB JavaScript heap, the limit a deployed isolate has.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import WebSocket from "ws";
import { readMessage, section } from "../../../core/src/read/index.ts";
import { hostile, type Shape } from "../../../core/tests/hostile.ts";
import { client, evictSession, type Fixture, route, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;
type Holds = { sessions: string[]; owed: boolean; deliveries: string[] };

const ADDRESS = "198.51.100.1";
const PASSWORD = "correct horse";
const MIB = 1024 * 1024;
const NOW = Date.now();
const MIGRATION = readFileSync(
  new URL("../../migrations/0001_receiving.sql", import.meta.url),
  "utf8",
);

const hex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const latin1 = (text: string) => Buffer.from(text, "latin1");

/** A UUIDv7-shaped delivery id `ms` after this run began, since the mailbox's cursor reads its millisecond prefix. */
function idAt(ms: number): string {
  const h = (NOW + ms).toString(16).padStart(12, "0");
  return `${h.slice(0, 8)}-${h.slice(8)}-7000-8000-${hex(6)}`;
}

/** A small message of its own Message-ID and body. */
const mail = (messageId: string, body = "hello") =>
  latin1(
    `From: mary@example.net\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\nMessage-ID: <${messageId}>\r\n\r\n${body}\r\n`,
  );

/** The fixture as the scenarios use it. */
function fixture(worker: Fixture) {
  const d1 = async (sql: string, ...binds: (string | number | null)[]): Promise<unknown> =>
    (
      await worker.fetch("http://fixture/fixture/d1", {
        method: "POST",
        body: JSON.stringify({ sql, binds }),
      })
    ).json();
  /** A mailbox of a new name, with its address at fixture.test. */
  const mailbox = async (): Promise<string> => {
    const name = `mbx-${hex(4)}`;
    await d1("INSERT INTO mailboxes (id) VALUES (?)", name);
    await d1(
      "INSERT INTO addresses (local, domain, mailbox) VALUES (?, 'fixture.test', ?)",
      name,
      name,
    );
    return name;
  };
  /** A delivery row for `name` and, unless its bytes are null, its blob: what receiving leaves, with no ping. */
  const deliver = async (name: string, id: string, bytes: Uint8Array | null): Promise<void> => {
    if (bytes !== null) {
      await worker.fetch(`http://fixture/fixture/blob?key=blob/${id}`, {
        method: "PUT",
        body: bytes,
      });
    }
    await d1(
      "INSERT INTO deliveries (id, blob, mailbox, rcpt_to, received_at, via) VALUES (?, ?, ?, ?, ?, 'fixture')",
      id,
      `blob/${id}`,
      name,
      `${name}@fixture.test`,
      "2026-03-02T17:00:00.000Z",
    );
  };
  return {
    d1,
    mailbox,
    deliver,
    ping: (name: string) => route(worker, `/fixture/ping?mailbox=${name}`),
    /** Hands the receiving Worker one message for `name`, as the provider does. */
    receive: async (name: string, bytes: Uint8Array): Promise<unknown> =>
      (
        await worker.fetch(
          `http://fixture/fixture/receive?from=mary@example.net&to=${name}@fixture.test`,
          { method: "POST", body: bytes },
        )
      ).json(),
    holds: async (name: string): Promise<Holds> => {
      const answer = await route(worker, `/fixture/holds?mailbox=${name}`);
      if (typeof answer !== "object" || answer === null) throw new Error("holds is not an object");
      const { sessions, owed, deliveries } = answer as Record<string, unknown>;
      return {
        sessions: Array.isArray(sessions) ? sessions.map(String) : [],
        owed: owed === true,
        deliveries: Array.isArray(deliveries) ? deliveries.map(String) : [],
      };
    },
    /** How many times each session object's constructor has run, by its id. */
    made: async (): Promise<Record<string, number>> =>
      Object.fromEntries(
        Object.entries((await route(worker, "/fixture/stats")) ?? {}).map(([k, v]) => [
          k,
          Number(v),
        ]),
      ),
    stored: (id: string) => route(worker, `/fixture/stored?id=${id}`),
    /** A mail app connected through the IMAP Worker, as far along as asked. */
    app: async (name: string, then: "connected" | "logged-in" | "selected" | "idling") => {
      const c = await client(worker, "/imap", ADDRESS);
      await c.until("* OK");
      if (then === "connected") return c;
      await say(c, `a1 LOGIN ${name}@fixture.test "${PASSWORD}"`, "a1 OK");
      if (then === "logged-in") return c;
      await say(c, "a2 SELECT INBOX", "a2 OK");
      if (then === "idling") await say(c, "a3 IDLE", "+ idling");
      return c;
    },
  };
}

/** Sends one line and waits for `text` in what answers it; gives what arrived since. */
async function say(c: Client, line: string, text: string): Promise<string> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
  return c.received().slice(from);
}

/** Asks until the answer passes. Each ask is a round trip to the fixture; a hang is the runner's timeout to end. */
async function asked<T>(ask: () => Promise<T>, done: (answer: T) => boolean): Promise<T> {
  for (;;) {
    const answer = await ask();
    if (done(answer)) return answer;
  }
}

/** The octets of the first literal in a reply. */
function literal(reply: string): Buffer {
  const found = /\{(\d+)\}\r\n/.exec(reply);
  if (found === null) throw new Error(`no literal in: ${reply.slice(0, 200)}`);
  const at = found.index + found[0].length;
  return latin1(reply.slice(at, at + Number(found[1])));
}

/** A FETCH by UID of one item, its tag unique, answered in full: the literal that came back. */
async function fetched(c: Client, uid: number, item: string): Promise<Buffer> {
  const tag = `f${hex(4)}`;
  return literal(
    await say(c, `${tag} UID FETCH ${uid} (${item})`, `${tag} OK UID FETCH completed`),
  );
}

/** The Message-IDs a mail app reads for every message it holds. */
async function messageIds(c: Client): Promise<string[]> {
  const tag = `m${hex(4)}`;
  const reply = await say(
    c,
    `${tag} FETCH 1:* (BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])`,
    `${tag} OK FETCH completed`,
  );
  return [...reply.matchAll(/Message-ID: <([^>]+)>/g)].map((m) => String(m[1]));
}

const FEATURE = await loadFeature(new URL("./imap.feature", import.meta.url).pathname);

describeFeature(FEATURE, ({ BeforeAllScenarios, AfterAllScenarios, Scenario }) => {
  let worker: Fixture;
  let f: ReturnType<typeof fixture>;
  const open: Client[] = [];
  /** A mail app that is closed when the scenarios end. */
  const app = async (...given: Parameters<ReturnType<typeof fixture>["app"]>) => {
    const c = await f.app(...given);
    open.push(c);
    return c;
  };
  // Scenario 22 reads the mailbox scenario 20 filled.
  const HOSTILE: Shape[] = ["fields", "folded", "parts", "empty"];
  let hostileBox = "";

  BeforeAllScenarios(async () => {
    process.env["MINIFLARE_WORKERD_V8_FLAGS"] = "--max-old-space-size=128";
    worker = await startFixture(new URL("./imap-fixture/wrangler.jsonc", import.meta.url));
    f = fixture(worker);
    const made = await f.d1(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'deliveries'",
    );
    if (Array.isArray(made) && made.length === 0) {
      const statements = MIGRATION.replace(/^--.*$/gm, "")
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s !== "");
      for (const statement of statements) await f.d1(statement);
      await f.d1("INSERT INTO mailboxes (id) VALUES ('postmaster')");
      await f.d1("INSERT INTO domains (name, postmaster) VALUES ('fixture.test', 'postmaster')");
    }
  });
  AfterAllScenarios(async () => {
    for (const c of open) c.ws.terminate();
    await worker.dispose();
  });

  Scenario("New mail reaches every mail app, however it arrives", ({ Given, When, Then }) => {
    let name: string;
    let idler: Client;
    let second: Client;
    let gone: string;

    Given(
      "a person's INBOX open in one mail app in IDLE, and a second mail app logged in to the same mailbox",
      async () => {
        name = await f.mailbox();
        idler = await app(name, "idling");
        second = await app(name, "logged-in");
      },
    );

    When(
      "deliveries arrive out of order, close together, and one whose bytes are gone",
      async () => {
        // Out of order: the later id commits and is pulled before the earlier one.
        await f.deliver(name, idAt(5000), mail("later@x"));
        await f.ping(name);
        await f.deliver(name, idAt(0), mail("earlier@x"));
        await f.ping(name);
        // Close together: two commits, and two pings that overlap.
        await f.deliver(name, idAt(6000), mail("first@x"));
        await f.deliver(name, idAt(6001), mail("second@x"));
        await Promise.all([f.ping(name), f.ping(name)]);
        gone = idAt(7000);
        await f.deliver(name, gone, null);
        await f.ping(name);
      },
    );

    Then(
      "both apps are told of every delivery that can be read, each once, and none is lost",
      async () => {
        const ids = ["earlier@x", "first@x", "later@x", "second@x"];
        await idler.until("* 4 EXISTS");
        await asked(
          () => f.holds(name),
          (h) => !h.owed,
        );
        const told = [...idler.received().matchAll(/\* (\d+) EXISTS/g)].map((m) => Number(m[1]));
        // The first is SELECT's own count; each later one is greater, so no delivery was told twice.
        expect(told).toEqual([...new Set(told)].toSorted((a, b) => a - b));
        expect(told.at(-1)).toBe(4);
        await say(idler, "DONE", "a3 OK");
        expect((await messageIds(idler)).toSorted()).toEqual(ids);
        expect(await say(second, "a2 SELECT INBOX", "a2 OK")).toContain("* 4 EXISTS");
        expect((await messageIds(second)).toSorted()).toEqual(ids);
        const { deliveries } = await f.holds(name);
        expect(deliveries).toHaveLength(4);
        expect(deliveries).not.toContain(gone);
      },
    );
  });

  Scenario("One mail app's changes reach the others", ({ Given, When, Then }) => {
    let idler: Client;
    let other: Client;
    let answers: string[];

    Given("a person's INBOX open in two mail apps, one in IDLE", async () => {
      const name = await f.mailbox();
      await f.deliver(name, idAt(0), mail("one@x"));
      idler = await app(name, "idling");
      other = await app(name, "selected");
    });

    When("the other changes a flag and expunges a message", async () => {
      answers = [
        await say(other, "s1 STORE 1 +FLAGS (\\Seen)", "s1 OK"),
        await say(other, "s2 STORE 1 +FLAGS.SILENT (\\Deleted)", "s2 OK"),
        await say(other, "s3 EXPUNGE", "s3 OK"),
      ];
    });

    Then(
      "the idling app is told of both, and the app that made them is not kept waiting",
      async () => {
        // Each command was answered before the idling app had to be reached.
        expect(answers.map((a) => a.slice(a.lastIndexOf("s")))).toEqual([
          "s1 OK STORE completed\r\n",
          "s2 OK STORE completed\r\n",
          "s3 OK EXPUNGE completed\r\n",
        ]);
        await idler.until("* 1 FETCH (FLAGS (\\Seen");
        await idler.until("* 1 EXPUNGE");
      },
    );
  });

  Scenario(
    "A mail app not yet told of an expunge still reads the message",
    ({ Given, When, Then }) => {
      let one: Client;
      let other: Client;
      let body: Buffer;
      const message = mail("kept@x", "still here");

      Given("two mail apps with the same INBOX selected", async () => {
        const name = await f.mailbox();
        await f.deliver(name, idAt(0), message);
        one = await app(name, "selected");
        other = await app(name, "selected");
      });

      When("one expunges a message, and the other, not yet told, fetches it", async () => {
        await say(one, "x1 STORE 1 +FLAGS.SILENT (\\Deleted)", "x1 OK");
        await say(one, "x2 EXPUNGE", "x2 OK");
        const reply = await say(other, "x3 FETCH 1 (BODY.PEEK[])", "x3 OK FETCH completed");
        expect(reply).not.toContain("EXPUNGE");
        body = literal(reply);
      });

      Then(
        "the fetch answers with the message, and a fresh SELECT no longer shows it",
        async () => {
          expect(Buffer.compare(body, message)).toBe(0);
          expect(await say(other, "x4 SELECT INBOX", "x4 OK")).toContain("* 0 EXISTS");
        },
      );
    },
  );

  Scenario(
    "A mail app's conversation continues after its connection's object is evicted",
    ({ Given, When, Then }) => {
      const big = hostile("plain");
      let name: string;
      let c: Client;
      let id: string;
      let before: number;
      let partway: string;
      let known: string;
      let noop: string;
      let heard: string;
      let reply: Buffer;

      Given("a mail app connected through the IMAP Worker, with INBOX selected", async () => {
        name = await f.mailbox();
        await f.deliver(name, idAt(0), mail("one@x"));
        await f.deliver(name, idAt(1), mail("two@x"));
        await f.deliver(name, idAt(2), big);
        c = await app(name, "selected");
        [id = ""] = (await f.holds(name)).sessions;
        before = (await f.made())[id] ?? 0;
      });

      When(
        "the session object is evicted partway through a command, after another app expunged a message, and while idling",
        async () => {
          // Partway through a command: the first half is saved, with nothing to answer yet.
          const half = "c1 FETCH 1 (U";
          c.send(half);
          await asked(
            () => f.stored(id),
            (rows) => JSON.stringify(rows).includes(latin1(half).toString("hex").toUpperCase()),
          );
          await evictSession(worker, "imap", id);
          partway = await say(c, "ID)", "c1 OK");

          // After another app expunged: the tell wakes the evicted object, which must keep its client's view.
          await evictSession(worker, "imap", id);
          const other = await app(name, "selected");
          await say(other, "x1 STORE 1 +FLAGS.SILENT (\\Deleted)", "x1 OK");
          await say(other, "x2 EXPUNGE", "x2 OK");
          await asked(
            () => f.holds(name),
            (h) => !h.owed,
          );
          known = await say(c, "c2 FETCH 1 (UID)", "c2 OK");
          noop = await say(c, "c3 NOOP", "c3 OK");

          // While idling: mail arrives for an object that is not in memory.
          await say(c, "c4 IDLE", "+ idling");
          await evictSession(worker, "imap", id);
          const from = c.received().length;
          await f.deliver(name, idAt(3), mail("four@x"));
          await f.ping(name);
          await c.until("EXISTS", from);
          heard = c.received().slice(from);
          await say(c, "DONE", "c4 OK");

          reply = await fetched(c, 3, "BODY.PEEK[]");
        },
      );

      Then(
        "the app sees the same UIDs it knew, is told of the expunge, hears mail that arrived while it was evicted, and a 25 MiB reply arrives in order",
        async () => {
          expect((await f.made())[id]).toBeGreaterThanOrEqual(before + 3);
          expect(partway).toBe("* 1 FETCH (UID 1)\r\nc1 OK FETCH completed\r\n");
          expect(known).toBe("* 1 FETCH (UID 1)\r\nc2 OK FETCH completed\r\n");
          expect(noop).toBe("* 1 EXPUNGE\r\nc3 OK NOOP completed\r\n");
          expect(heard).toBe("* 3 EXISTS\r\n");
          expect(big.length).toBeGreaterThanOrEqual(25 * MIB);
          expect(Buffer.compare(reply, big)).toBe(0);
        },
      );
    },
  );

  Scenario(
    "A connection that never logs in writes nothing and is closed",
    ({ Given, When, Then }) => {
      let c: Client;
      let id: string;
      let first: unknown;
      let after: unknown;
      let code: number;

      Given("a client connected through the IMAP Worker that has not logged in", async () => {
        const known = Object.keys(await f.made());
        c = await app("nobody", "connected");
        [id = ""] = Object.keys(await f.made()).filter((key) => !known.includes(key));
        first = await f.stored(id);
        expect(first).not.toEqual([]);
      });

      When("it sends 1,000 NOOPs", async () => {
        for (let i = 0; i < 100; i++) await say(c, "n NOOP", "n OK");
        after = await f.stored(id);
        // The other 900 leave before the close arrives, since nothing here waits between them.
        for (let i = 100; i < 1000; i++) c.send("n NOOP\r\n");
        code = await c.closed;
      });

      Then("nothing is saved for it, and it is closed", async () => {
        expect(after).toEqual(first);
        expect(code).toBe(1000);
        expect(c.received().match(/n OK NOOP completed\r\n/g)).toHaveLength(100);
        expect(await f.stored(id)).toEqual([]);
      });
    },
  );

  Scenario("An idling mail app hears new mail", ({ Given, When, Then }) => {
    let name: string;
    let c: Client;

    Given(
      "a mail app logged in through the IMAP Worker, with INBOX selected and idling",
      async () => {
        name = await f.mailbox();
        c = await app(name, "idling");
      },
    );

    When("new mail reaches its mailbox", async () => {
      expect(await f.receive(name, mail("new@x"))).toEqual({ rejected: null });
    });

    Then("the app is told", async () => {
      await c.until("* 1 EXISTS", c.received().indexOf("+ idling"));
    });
  });

  Scenario("Only the bridge reaches an IMAP session", ({ Given, When, Then }) => {
    let known: string[];
    let statuses: number[];

    /** One upgrade request to /imap: 101 when a session answered it, else the status that refused it. */
    const upgrade = async (authorization?: string): Promise<number> => {
      const { host } = await worker.url;
      const ws = new WebSocket(`ws://${host}/imap`, {
        headers: {
          "x-client-address": ADDRESS,
          ...(authorization === undefined ? {} : { authorization }),
        },
      });
      return new Promise<number>((resolve, reject) => {
        ws.on("unexpected-response", (request, response) => {
          request.destroy();
          resolve(response.statusCode ?? 0);
        });
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
        ws.on("error", reject);
      });
    };

    Given("the Worker in front of the session objects, with its bridge secret set", async () => {
      known = Object.keys(await f.made());
    });

    When(
      "a request arrives with a wrong secret, with no secret, and from the bridge with the secret",
      async () => {
        statuses = [
          await upgrade("Bearer wrong"),
          await upgrade(),
          await upgrade("Bearer fixture-secret"),
        ];
      },
    );

    Then("only the bridge's request reaches a session", async () => {
      expect(statuses).toEqual([401, 401, 101]);
      const reached = Object.keys(await f.made()).filter((key) => !known.includes(key));
      expect(reached).toHaveLength(1);
    });
  });

  Scenario(
    "Receiving announces new mail to the mailbox it accepted for",
    ({ Given, When, Then }) => {
      let name: string;
      let verdict: unknown;

      Given("the receiving Worker with the mailbox object bound", async () => {
        name = await f.mailbox();
        expect((await f.holds(name)).deliveries).toEqual([]);
      });

      When("the provider hands it a message accepted for a mailbox", async () => {
        verdict = await f.receive(name, mail("announced@x"));
      });

      Then("that mailbox is told", async () => {
        expect(verdict).toEqual({ rejected: null });
        // Nothing but the announcement has asked the mailbox to pull.
        expect((await f.holds(name)).deliveries).toHaveLength(1);
      });
    },
  );

  Scenario("A hostile message does not stop a person's mailbox", ({ Given, When, Then }) => {
    let c: Client;
    let selected: string;

    Given(
      "a mailbox under a 128 MB heap holding a 25 MiB delivery of each hostile shape, and a good delivery after them",
      async () => {
        hostileBox = await f.mailbox();
        for (const [i, shape] of HOSTILE.entries()) {
          await f.deliver(hostileBox, idAt(i), hostile(shape));
        }
        await f.deliver(hostileBox, idAt(HOSTILE.length), mail("good@x"));
      },
    );

    When("a mail app logs in and selects INBOX", async () => {
      c = await app(hostileBox, "logged-in");
      selected = await say(c, "a2 SELECT INBOX", "a2 OK");
    });

    Then("the mailbox opens, and the good delivery is there", async () => {
      expect(selected).toContain(`* ${HOSTILE.length + 1} EXISTS`);
      expect((await messageIds(c)).at(-1)).toBe("good@x");
    });
  });

  Scenario("A mail app opens a message at the provider's 25 MiB limit", ({ Given, When, Then }) => {
    const plain = hostile("plain");
    const attachment = hostile("attachment");
    let c: Client;
    let whole: Buffer;
    let structure: string;
    let header: Buffer;
    let part: Buffer;
    let partial: Buffer;

    Given(
      "a mailbox under a 128 MB heap holding a 25 MiB message of plain text and one with a large attachment",
      async () => {
        const name = await f.mailbox();
        await f.deliver(name, idAt(0), plain);
        await f.deliver(name, idAt(1), attachment);
        c = await app(name, "selected");
      },
    );

    When(
      "a mail app fetches the first whole, and the structure, header, a part and a partial range of the second",
      async () => {
        whole = await fetched(c, 1, "BODY.PEEK[]");
        structure = await say(c, "b1 UID FETCH 2 (BODYSTRUCTURE)", "b1 OK");
        header = await fetched(c, 2, "BODY.PEEK[HEADER]");
        part = await fetched(c, 2, "BODY.PEEK[2]");
        partial = await fetched(c, 2, "BODY.PEEK[]<0.65536>");
      },
    );

    Then("every fetch is answered with the stored octets", () => {
      const read = readMessage(attachment);
      const second = section(read.root, "2")?.body ?? { start: 0, end: 0 };
      expect(Buffer.compare(whole, plain)).toBe(0);
      expect(structure).toContain(
        `"application" "pdf" NIL NIL NIL "base64" ${second.end - second.start}`,
      );
      expect(Buffer.compare(header, attachment.subarray(0, read.root.body.start))).toBe(0);
      expect(part.length).toBeGreaterThan(24 * MIB);
      expect(Buffer.compare(part, attachment.subarray(second.start, second.end))).toBe(0);
      expect(Buffer.compare(partial, attachment.subarray(0, 65536))).toBe(0);
    });
  });

  Scenario("A mail app can read a hostile message at the limit", ({ Given, When, Then }) => {
    let c: Client;
    const same: [Shape, boolean][] = [];

    Given("the same mailbox holding 25 MiB messages of each hostile shape", async () => {
      c = await app(hostileBox, "selected");
    });

    When("a mail app fetches each whole", async () => {
      for (const [i, shape] of HOSTILE.entries()) {
        const reply = await fetched(c, i + 1, "BODY.PEEK[]");
        same.push([shape, Buffer.compare(reply, hostile(shape)) === 0]);
      }
    });

    Then("every fetch is answered", () => {
      expect(same).toEqual(HOSTILE.map((shape) => [shape, true]));
    });
  });

  Scenario("A fetch does not copy the message", ({ Given, When, Then }) => {
    const message = hostile("attachment");
    let c: Client;
    let whole: Buffer;
    let part: Buffer;
    let partial: Buffer;

    Given("a mailbox holding a 25 MiB message", async () => {
      const name = await f.mailbox();
      await f.deliver(name, idAt(0), message);
      c = await app(name, "selected");
    });

    When("a mail app fetches it whole, by part and by partial range", async () => {
      whole = await fetched(c, 1, "BODY.PEEK[]");
      part = await fetched(c, 1, "BODY.PEEK[2]");
      partial = await fetched(c, 1, "BODY.PEEK[]<1048576.1048576>");
    });

    Then("every fetch is answered, with ArrayBuffers counted against the memory bound", () => {
      const second = section(readMessage(message).root, "2")?.body ?? { start: 0, end: 0 };
      expect(Buffer.compare(whole, message)).toBe(0);
      expect(Buffer.compare(part, message.subarray(second.start, second.end))).toBe(0);
      expect(Buffer.compare(partial, message.subarray(MIB, 2 * MIB))).toBe(0);
    });
  });
});
