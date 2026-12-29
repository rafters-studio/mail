// Stored mail on local workerd: the real receiving, submission, IMAP and sending Workers and objects
// over the real migrations, with everything stored read back after each.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { BOUNCED, metadata } from "../documented-events.ts";
import { client, type Fixture, route, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;
/** One SQLite's rows, by table. */
type Tables = Record<string, Record<string, unknown>[]>;
type Stored = {
  objects: { key: string }[];
  database: Tables;
  boxes: Record<string, Tables>;
  handed: number;
};

const ADDRESS = "198.51.100.1";
const CONFIG = new URL("./fixture/storage.jsonc", import.meta.url);
const SECRET = { BLOB_SECRET: { type: "plain_text" as const, value: "fixture-blob-secret" } };

const hex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** The statements of the package's migrations, their comment lines dropped. */
const MIGRATIONS = ["0001_receiving", "0002_sending", "0004_sent"].flatMap((name) =>
  readFileSync(new URL(`../../migrations/${name}.sql`, import.meta.url), "utf8")
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((statement) => statement.trim() !== ""),
);

/** A mailbox of its own on a domain of its own, which catches every address at it. */
type Person = { mailbox: string; domain: string; address: string };
function person(): Person {
  const mailbox = `mbx-${hex(6)}`;
  const domain = `${hex(6)}.test`;
  return { mailbox, domain, address: `${mailbox}@${domain}` };
}

/** A fresh fixture with the migrations applied and these people in its directory. */
async function started(people: Person[], secret: typeof SECRET | object): Promise<Fixture> {
  const worker = await startFixture(CONFIG, { ...secret }, { persist: false });
  const statements = [
    ...MIGRATIONS,
    ...people.flatMap(({ mailbox, domain }) => [
      `INSERT INTO mailboxes (id) VALUES ('${mailbox}')`,
      `INSERT INTO domains (name, postmaster, catch_all) VALUES ('${domain}', '${mailbox}', '${mailbox}')`,
      `INSERT INTO addresses (local, domain, mailbox) VALUES ('${mailbox}', '${domain}', '${mailbox}')`,
    ]),
  ];
  const applied = await worker.fetch("http://fixture/fixture/sql", {
    method: "POST",
    body: JSON.stringify(statements),
  });
  expect(applied.status).toBe(200);
  return worker;
}

/** Everything stored, with what each named mailbox object holds. */
async function stored(worker: Fixture, mailboxes: string[] = []): Promise<Stored> {
  const query = mailboxes.map((name) => `mailbox=${encodeURIComponent(name)}`).join("&");
  return (await route(worker, `/fixture/stored?${query}`)) as Stored;
}

/** Email Routing hands the receiving Worker one message, through wrangler's local email route. */
async function arrive(worker: Fixture, from: string, to: string, raw: string) {
  const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const response = await worker.fetch(`http://fixture/cdn-cgi/handler/email?${query}`, {
    method: "POST",
    body: raw,
  });
  return { status: response.status, text: await response.text() };
}

/** Sends lines and waits for `text` in what answers them. */
async function say(c: Client, line: string, text: string): Promise<void> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
}

/** One connection that logs in and sends one message, then quits. */
async function submit(worker: Fixture, from: Person, to: string, message: string): Promise<void> {
  const app = await client(worker, "/submit", ADDRESS);
  await say(app, "EHLO x", "250 AUTH");
  await say(app, `AUTH PLAIN ${btoa(`\0${from.address}\0pw`)}`, "235 Ok");
  await say(app, `MAIL FROM:<${from.address}>`, "250 Ok");
  await say(app, `RCPT TO:<${to}>`, "250 Ok");
  await say(app, "DATA", "354");
  await say(app, `${message}.`, "250 Ok");
  await say(app, "QUIT", "221");
  await app.closed;
}

const written = (from: string, to: string, id: string) =>
  `From: ${from}\r\nTo: ${to}\r\nSubject: stored\r\nDate: Tue, 03 Nov 2026 12:00:00 +0000\r\nMessage-ID: <${id}>\r\n\r\nhello\r\n`;

const feature = await loadFeature(new URL("./storage.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  let worker: Fixture | null = null;
  AfterEachScenario(async () => {
    await worker?.dispose();
    worker = null;
  });
  const fixture = (): Fixture => {
    if (worker === null) throw new Error("the fixture has not started");
    return worker;
  };

  Scenario(
    "A message received for two mailboxes is two copies, and no key or row names who sent it",
    ({ Given, When, Then }) => {
      const people = [person(), person()];
      const sender = `sender-${hex(6)}@elsewhere.test`;
      const id = `id-${hex(12)}@elsewhere.test`;
      const recipients = people.map(({ domain }) => `recipient-${hex(6)}@${domain}`);
      const raw = written(sender, recipients.join(", "), id);

      Given("the receiving Worker and the mailbox object with a secret bound", async () => {
        worker = await started(people, SECRET);
      });

      When(
        "a message with a known sender, recipient and Message-ID is received for two mailboxes, and each mailbox pulls it",
        async () => {
          // One invocation per envelope recipient; each accept pings its mailbox, which pulls.
          for (const to of recipients) {
            expect((await arrive(fixture(), sender, to, raw)).status).toBe(200);
          }
        },
      );

      Then(
        "each mailbox holds its own copy under its own key, the hashes in the two keys differ, and no key or row names the sender, the recipient or the Message-ID",
        async () => {
          const names = people.map(({ mailbox }) => mailbox);
          const all = await stored(fixture(), names);
          const keys = names.map((name) => {
            const messages = all.boxes[name]?.["messages"] ?? [];
            expect(messages).toHaveLength(1);
            return String(messages[0]?.["blob"]);
          });
          expect(all.objects.map(({ key }) => key).sort()).toEqual([...keys].sort());
          keys.forEach((key, i) => expect(key).toMatch(new RegExp(`^${names[i]}/[0-9a-f]{64}$`)));
          expect(new Set(keys.map((key) => key.split("/")[1])).size).toBe(2);
          const everything = JSON.stringify([all.objects, all.database, all.boxes]);
          for (const name of [sender, ...recipients, id]) expect(everything).not.toContain(name);
        },
      );
    },
  );

  Scenario("The same message sent twice is kept once", ({ Given, When, Then }) => {
    const sean = person();
    const to = "mary@example.net";
    const message = written(sean.address, to, `id-${hex(12)}@${sean.domain}`);

    Given("a person logged in to the submission session, with a secret bound", async () => {
      worker = await started([sean], SECRET);
    });

    When("their mail app sends the same message in two connections", async () => {
      await submit(fixture(), sean, to, message);
      await submit(fixture(), sean, to, message);
    });

    Then("nothing is sent a second time, and their Sent holds one copy", async () => {
      const sent = `${sean.mailbox}/Sent`;
      const all = await stored(fixture(), [sent]);
      expect(all.handed).toBe(1);
      expect(all.boxes[sent]?.["messages"]).toHaveLength(1);
      expect(all.objects).toHaveLength(1);
      expect(all.objects[0]?.key.startsWith(`${sent}/`)).toBe(true);
    });
  });

  Scenario("A later bounce reaches the person", ({ Given, When, Then }) => {
    const sean = person();
    const to = "nobody@example.net";
    let app: Client;

    Given("a message a person sent, and the sending Worker with a secret bound", async () => {
      worker = await started([sean], SECRET);
      await submit(worker, sean, to, written(sean.address, to, `id-${hex(12)}@${sean.domain}`));
      app = await client(worker, "/imap", ADDRESS);
      await app.until("* OK");
      await say(app, `a LOGIN ${sean.address} pw`, "a OK");
      await say(app, "b SELECT INBOX", "b OK");
      await say(app, "c IDLE", "+ idling");
    });

    When("the provider reports it bounced", async () => {
      const [send] = (await stored(fixture())).database["sends"] ?? [];
      const response = await fixture().fetch("http://fixture/fixture/event", {
        method: "POST",
        body: JSON.stringify({
          ...BOUNCED,
          payload: { ...BOUNCED.payload, messageId: send?.["provider_id"], recipient: to },
          metadata: { ...metadata, eventTimestamp: new Date().toISOString() },
        }),
      });
      expect(response.status).toBe(200);
    });

    Then("a notice arrives in that person's mailbox", async () => {
      await app.until("* 1 EXISTS");
      await say(app, "DONE", "c OK");
      await say(app, "d FETCH 1 BODY[]", "d OK");
      expect(app.received()).toContain(to);
      // The notice is keyed for the person's own mailbox; the Sent copy's key has /Sent before the hash.
      const { objects } = await stored(fixture());
      const own = new RegExp(`^${sean.mailbox}/[0-9a-f]{64}$`);
      expect(objects.filter(({ key }) => own.test(key))).toHaveLength(1);
      app.ws.close();
      await app.closed;
    });
  });

  Scenario("With no secret, mail fails loudly and keeps nothing", ({ Given, When, Then }) => {
    const sean = person();
    let answer: Awaited<ReturnType<typeof arrive>>;

    Given("a receiving Worker whose secret is unset", async () => {
      worker = await started([sean], {});
    });

    When("a message arrives", async () => {
      const raw = written("mary@example.com", sean.address, `id-${hex(12)}@example.com`);
      answer = await arrive(fixture(), "mary@example.com", sean.address, raw);
    });

    Then("the Worker fails with an error naming BLOB_SECRET, and nothing is kept", async () => {
      expect(answer.status).not.toBe(200);
      expect(answer.text).toContain("BLOB_SECRET");
      const all = await stored(fixture());
      expect(all.objects).toEqual([]);
      expect(all.database["deliveries"]).toEqual([]);
    });
  });
});
