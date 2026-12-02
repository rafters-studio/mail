// What a person sending from a mail app does, on local workerd (form 01a19de8): the real Worker, the
// real submission, session and mailbox objects, D1 with the package's migrations, R2, and a provider
// that answers by the recipient's name. A mail app here is a WebSocket, as the bridge opens one.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { z } from "zod";
import { client, type Fixture, route, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;
type Person = Awaited<ReturnType<typeof person>>;
type Statement = { sql: string; values?: (string | number | null)[] };

const ADDRESS = "198.51.100.1";
const OK = "250 Ok\r\n";
const hex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const rowsSchema = z.array(z.array(z.record(z.string(), z.unknown())));

/** Runs statements on the fixture's D1, and gives each one's rows. */
async function sql(worker: Fixture, ...statements: Statement[]) {
  const answer = await worker.fetch("http://fixture/fixture/sql", {
    method: "POST",
    body: JSON.stringify(statements),
  });
  return rowsSchema.parse(await answer.json());
}

/** Sets a value the fixture reads: a login, the clock, or the order to stop. */
async function keep(worker: Fixture, key: string, value: unknown): Promise<void> {
  const text = encodeURIComponent(JSON.stringify(value));
  await route(worker, `/fixture/keep?key=${encodeURIComponent(key)}&value=${text}`);
}

/** The package's migrations, once for the fixture's database, which outlives a run. */
async function migrate(worker: Fixture): Promise<void> {
  const [made] = await sql(worker, {
    sql: "SELECT name FROM sqlite_master WHERE name = 'submissions'",
  });
  if (made?.length !== 0) return;
  const statements = ["0001_receiving.sql", "0002_sending.sql", "0004_sent.sql"]
    .map((name) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8"))
    .join("\n")
    .replace(/^--.*$/gm, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  statements.push("CREATE TABLE fixture_handed (rcpt TEXT NOT NULL)");
  await sql(worker, ...statements.map((statement) => ({ sql: statement })));
}

/** A person with a mailbox, one address of their own, a password, and a login that reads their Sent. */
async function person(worker: Fixture) {
  const tag = hex(4);
  const domain = `d${tag}.test`;
  const made = {
    tag,
    domain,
    mailbox: `box-${tag}`,
    user: `sean@${domain}`,
    sent: `sent-${tag}`,
    password: `pw-${tag}`,
    /** A recipient of this person alone; the provider answers by the name before the `@`. */
    to: (name: string) => `${name}@r${tag}.example`,
  };
  await sql(
    worker,
    { sql: "INSERT INTO mailboxes (id) VALUES (?)", values: [made.mailbox] },
    { sql: "INSERT INTO domains (name, postmaster) VALUES (?, ?)", values: [domain, made.mailbox] },
    {
      sql: "INSERT INTO addresses (local, domain, mailbox) VALUES ('sean', ?, ?)",
      values: [domain, made.mailbox],
    },
  );
  await keep(worker, `login:${made.user}`, { password: made.password, mailbox: made.mailbox });
  await keep(worker, `login:${made.sent}`, {
    password: made.password,
    mailbox: `${made.mailbox}/Sent`,
  });
  return made;
}

/** The message a person sends: the same bytes each time it is asked for. */
const message = (p: Person, body = "body\r\n"): string =>
  `From: ${p.user}\r\nTo: ${p.to("ok")}\r\nSubject: Hi\r\nDate: Mon, 2 Mar 2026 10:00:00 -0700\r\nMessage-ID: <m-${p.tag}@${p.domain}>\r\n\r\n${body}`;

/** Sends text and gives the reply line it earns. */
async function reply(c: Client, text: string): Promise<string> {
  const from = c.received().length;
  c.send(text);
  await c.until("\r\n", from);
  return c.received().slice(from);
}

/** A mail app past its login. */
async function app(worker: Fixture, p: Person): Promise<Client> {
  const c = await client(worker, "/submit", ADDRESS);
  await c.until("220 ");
  c.send("EHLO app.example\r\n");
  await c.until("250 AUTH PLAIN LOGIN\r\n");
  expect(await reply(c, `AUTH PLAIN ${btoa(`\0${p.user}\0${p.password}`)}\r\n`)).toBe("235 Ok\r\n");
  return c;
}

/** The envelope and DATA, after which the app's next bytes are the message. */
async function begin(c: Client, p: Person, to: string[]): Promise<void> {
  expect(await reply(c, `MAIL FROM:<${p.user}>\r\n`)).toBe(OK);
  for (const address of to) expect(await reply(c, `RCPT TO:<${address}>\r\n`)).toBe(OK);
  expect(await reply(c, "DATA\r\n")).toContain("354 ");
}

/** One whole send, and its reply. */
async function send(c: Client, p: Person, to: string[], text = message(p)): Promise<string> {
  await begin(c, p, to);
  return reply(c, `${text}.\r\n`);
}

/** The recipients the provider was handed a message for, of this person's. */
async function handed(worker: Fixture, p: Person): Promise<unknown[]> {
  const [rows] = await sql(worker, {
    sql: "SELECT rcpt FROM fixture_handed WHERE rcpt LIKE ? ORDER BY rcpt",
    values: [`%@r${p.tag}.example`],
  });
  return (rows ?? []).map((row) => row["rcpt"]);
}

/** What a mail app reading a mailbox over IMAP sees: how many messages, and the first of them. */
async function mailbox(worker: Fixture, user: string, password: string) {
  const c = await client(worker, "/imap", ADDRESS);
  const say = async (line: string, text: string): Promise<string> => {
    const from = c.received().length;
    c.send(`${line}\r\n`);
    await c.until(text, from);
    return c.received().slice(from);
  };
  await say(`a LOGIN ${user} ${password}`, "a OK");
  const count = Number(/\* (\d+) EXISTS/.exec(await say("b SELECT INBOX", "b OK"))?.[1]);
  const first = count > 0 ? await say("c FETCH 1 (RFC822)", "c OK") : "";
  c.ws.close();
  await c.closed;
  return { count, first };
}

const SUBMIT = await loadFeature(new URL("./submit.feature", import.meta.url).pathname);

describeFeature(SUBMIT, ({ BeforeAllScenarios, AfterAllScenarios, Scenario }) => {
  let started: Fixture | null = null;
  let clock = 0;
  const worker = (): Fixture => {
    if (started === null) throw new Error("the fixture has not started");
    return started;
  };
  /** Moves the sessions' clock on, through the `now` port the fixture gives every object. */
  const pass = async (ms: number): Promise<void> => {
    clock += ms;
    await keep(worker(), "clock", clock);
  };

  BeforeAllScenarios(async () => {
    started = await startFixture(new URL("./fixture/submit/wrangler.jsonc", import.meta.url));
    await migrate(started);
    await keep(started, "clock", clock);
  });
  AfterAllScenarios(async () => {
    await started?.dispose();
  });

  Scenario("A mail app's retry sends nothing twice", ({ Given, When, Then }) => {
    let p: Person;
    let again: string;

    Given("a person whose message was sent and whose reply was dropped", async () => {
      p = await person(worker());
      const first = await app(worker(), p);
      // The reply is waited for only to know the send finished: the app goes without acting on it.
      await send(first, p, [p.to("ok")]);
      first.ws.close();
      await first.closed;
      expect(await handed(worker(), p)).toEqual([p.to("ok")]);
    });

    When("their mail app sends the same bytes again", async () => {
      again = await send(await app(worker(), p), p, [p.to("ok")]);
    });

    Then(
      "nothing is sent a second time, and the app gets the answer the first try earned",
      async () => {
        expect(again).toBe(OK);
        expect(await handed(worker(), p)).toEqual([p.to("ok")]);
      },
    );
  });

  Scenario("The reply says what happened to the recipients", ({ Given, When, Then }) => {
    let p: Person;
    let c: Client;
    let answer: string;

    Given("a person logged in to the submission session", async () => {
      p = await person(worker());
      c = await app(worker(), p);
    });

    When(
      "they send to recipients of whom one is accepted and one is refused for good",
      async () => {
        answer = await send(c, p, [p.to("ok"), p.to("refused")]);
      },
    );

    Then(
      "the reply accepts the message, and it is not said to have reached the refused recipient",
      async () => {
        expect(answer).toBe(OK);
        const [log] = await sql(worker(), {
          sql: "SELECT recipient, state, final FROM sends WHERE recipient LIKE ? ORDER BY recipient",
          values: [`%@r${p.tag}.example`],
        });
        expect(log).toEqual([
          { recipient: p.to("ok"), state: "accepted", final: null },
          { recipient: p.to("refused"), state: "refused", final: 1 },
        ]);
      },
    );
  });

  Scenario("A failure after the reply reaches the person as mail", ({ Given, When, Then }) => {
    let p: Person;
    let c: Client;

    Given("a person logged in to the submission session", async () => {
      p = await person(worker());
      c = await app(worker(), p);
    });

    When("they send a message and one recipient is refused", async () => {
      expect(await send(c, p, [p.to("ok"), p.to("refused")])).toBe(OK);
    });

    Then("a notice naming that recipient arrives in their mailbox", async () => {
      const inbox = await mailbox(worker(), p.user, p.password);
      expect(inbox.count).toBe(1);
      expect(inbox.first).toContain("Subject: Not delivered: Hi");
      expect(inbox.first).toContain(p.to("refused"));
      expect(inbox.first).not.toContain(p.to("ok"));
    });
  });

  Scenario("Mail keeps what a person sent", ({ Given, When, Then }) => {
    let p: Person;

    Given("a person's mailbox and their mail app", async () => {
      p = await person(worker());
    });

    When(
      "the app sends a message the provider accepts, the object is stopped before it finishes keeping it, and the app sends the same bytes again",
      async () => {
        const first = await app(worker(), p);
        await begin(first, p, [p.to("ok")]);
        await keep(worker(), "stop", true);
        const before = first.received().length;
        first.send(`${message(p)}.\r\n`);
        // The event: the stopped object's socket closes, with no reply.
        await first.closed;
        expect(first.received().slice(before)).toBe("");
        expect(await handed(worker(), p)).toEqual([p.to("ok")]);
        expect(await send(await app(worker(), p), p, [p.to("ok")])).toBe(OK);
      },
    );

    Then("the person's Sent holds one copy of what was sent", async () => {
      const sent = await mailbox(worker(), p.sent, p.password);
      expect(sent.count).toBe(1);
      expect(sent.first).toContain(message(p));
      expect(await handed(worker(), p)).toEqual([p.to("ok")]);
    });
  });

  Scenario("A retry is answered from the send log", ({ Given, When, Then }) => {
    let p: Person;
    let to: string[];
    let again: string;

    Given(
      "a message already sent once, its recipients held as accepted, refused for good and unknown",
      async () => {
        p = await person(worker());
        to = [p.to("lost"), p.to("ok"), p.to("refused")];
        expect(await send(await app(worker(), p), p, to)).toBe(OK);
        // Past the 900 seconds in which an unknown row may belong to an attempt still running.
        await pass(900_000);
      },
    );

    When("the mail app sends the same bytes again", async () => {
      again = await send(await app(worker(), p), p, to);
    });

    Then(
      "each recipient is answered from what the send log holds, and none already reached is sent to",
      async () => {
        expect(again).toBe(OK);
        expect(await handed(worker(), p)).toEqual(to);
        // The retry's notice names the same failures, so it is the same message in the mailbox.
        const inbox = await mailbox(worker(), p.user, p.password);
        expect(inbox.count).toBe(1);
        expect(inbox.first).toContain(p.to("refused"));
        expect(inbox.first).toContain(`${p.to("lost")}: may not have gone`);
        expect(inbox.first).not.toContain(p.to("ok"));
      },
    );
  });

  Scenario("A later bounce reaches the mailbox that sent the message", ({ Given, When, Then }) => {
    let p: Person;
    let other: Person;
    let said: unknown;

    Given(
      "a message a person sent, whose sending address has since moved to another mailbox",
      async () => {
        p = await person(worker());
        other = await person(worker());
        expect(await send(await app(worker(), p), p, [p.to("ok")])).toBe(OK);
        await sql(worker(), {
          sql: "UPDATE addresses SET mailbox = ? WHERE domain = ?",
          values: [other.mailbox, p.domain],
        });
        await keep(worker(), `login:${p.user}-moved`, {
          password: other.password,
          mailbox: other.mailbox,
        });
      },
    );

    When("the provider reports it bounced", async () => {
      // Cloudflare's documented bounced event, about this send (event-subscriptions, 2026-11-02).
      const event = {
        type: "cf.email.sending.message.bounced",
        source: {
          type: "email.sending",
          zoneId: "023e105f4ecef8ad9ca31a8372d0c353",
          domain: p.domain,
        },
        payload: {
          eventId: `event-${p.tag}`,
          messageId: `cf-${p.to("ok")}`,
          sender: p.user,
          recipient: p.to("ok"),
          subject: "Hi",
          terminal: true,
          delivery: {
            status: "bounced",
            provider: "external_smtp",
            deliveryTimeMs: 2143,
            smtpStatusCode: "550",
            smtpEnhancedStatusCode: "5.1.1",
            smtpResponse: "550 5.1.1 User unknown",
          },
          bounce: {
            type: "hard",
            classification: "permanent_failure",
            reason: "550 5.1.1 User unknown",
          },
        },
        metadata: {
          accountId: "f9f79265f388666de8122cfb508d7776",
          eventSubscriptionId: "1830c4bb612e43c3af7f4cada31fbf3f",
          eventSchemaVersion: 1,
          eventTimestamp: "2026-06-01T02:48:57.132Z",
        },
      };
      const answer = await worker().fetch("http://fixture/fixture/event", {
        method: "POST",
        body: JSON.stringify(event),
      });
      said = await answer.json();
    });

    Then(
      "the notice arrives in the mailbox that sent it, never the address's new one",
      async () => {
        expect(said).toEqual(["ack"]);
        const inbox = await mailbox(worker(), p.user, p.password);
        expect(inbox.count).toBe(1);
        expect(inbox.first).toContain(p.to("ok"));
        expect(inbox.first).toContain("550 5.1.1 User unknown");
        const moved = await mailbox(worker(), `${p.user}-moved`, other.password);
        expect(moved.count).toBe(0);
      },
    );
  });

  Scenario("A mail app sends a message, pausing partway through", ({ Given, When, Then }) => {
    let p: Person;
    let c: Client;
    let answer: string;

    Given("the Worker in front with the submission path, and a mail app logged in", async () => {
      p = await person(worker());
      c = await app(worker(), p);
    });

    When("the app sends a message and pauses 12 seconds partway through its data", async () => {
      await begin(c, p, [p.to("ok")]);
      c.send(message(p, "before the pause\r\n"));
      // The pause itself: workerd evicts an idle object on its own clock, which no port moves.
      await new Promise((resolve) => setTimeout(resolve, 12_000)); // no-timing: event wait
      answer = await reply(c, "after the pause\r\n.\r\n");
    });

    Then("the message is accepted whole", async () => {
      expect(answer).toBe(OK);
      const sent = await mailbox(worker(), p.sent, p.password);
      expect(sent.first).toContain(message(p, "before the pause\r\nafter the pause\r\n"));
    });
  });

  Scenario(
    "A silent submission session is closed, and a busy one is not",
    ({ Given, When, Then }) => {
      let p: Person;
      let busy: Client;
      let silent: Client;
      let fired: unknown;

      Given("a logged-in session that is sending data, and another that is silent", async () => {
        p = await person(worker());
        busy = await app(worker(), p);
        silent = await app(worker(), p);
        await begin(busy, p, [p.to("ok")]);
      });

      When("300 seconds pass on the sessions' clock", async () => {
        await pass(299_000);
        busy.send(message(p, ""));
        await pass(1_000);
        // The runtime runs an alarm when its time comes; the fixture does, on the clock the test moved.
        fired = await route(worker(), `/fixture/fire?mailbox=${p.mailbox}`);
      });

      Then("the silent session is closed with 421, and the busy one stays open", async () => {
        await silent.until("421 Idle\r\n");
        expect(await silent.closed).toBe(1000);
        expect(fired).toHaveLength(2);
        expect(fired).toContain(true);
        expect(fired).toContain(false);
        expect(await reply(busy, "body\r\n.\r\n")).toBe(OK);
      });
    },
  );
});
