// What is logged, on local workerd: the real receiving, submission and IMAP Workers and objects, each
// failure thrown where they meet a binding. @criterion-3 is the bridge's, which its Rust tests show, so
// it is left out here by its tag.
import { readFileSync } from "node:fs";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { client, type Fixture, route, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;

const ADDRESS = "198.51.100.1";
const CONFIG = new URL("./fixture/logs.jsonc", import.meta.url);
/** What a failure's message says of a person, none of which a line may hold. */
const PRIVATE = ["jane@private.test", "<secret-id@private.test>", "the private subject"];
const MESSAGE = `cannot take ${PRIVATE.join(" ")}`;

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

/** A mailbox of its own, so what one failure leaves behind meets no other. */
type Person = { mailbox: string; address: string; domain: string };
function person(): Person {
  const mailbox = `mbx-${hex(6)}`;
  const domain = `${hex(6)}.test`;
  return { mailbox, domain, address: `${mailbox}@${domain}` };
}

/** A fresh fixture with the migrations applied and these people in its directory. */
async function started(people: Person[]): Promise<Fixture> {
  const worker = await startFixture(CONFIG, {}, { persist: false });
  const applied = await worker.fetch("http://fixture/fixture/sql", {
    method: "POST",
    body: JSON.stringify([
      ...MIGRATIONS,
      ...people.flatMap(({ mailbox, domain }) => [
        `INSERT INTO mailboxes (id) VALUES ('${mailbox}')`,
        `INSERT INTO domains (name, postmaster, catch_all) VALUES ('${domain}', '${mailbox}', '${mailbox}')`,
        `INSERT INTO addresses (local, domain, mailbox) VALUES ('${mailbox}', '${domain}', '${mailbox}')`,
      ]),
    ]),
  });
  expect(applied.status).toBe(200);
  return worker;
}

/** Email Routing hands the receiving Worker one message, which pings the mailbox. */
async function arrive(worker: Fixture, { address }: Person): Promise<void> {
  const query = `from=mary%40example.com&to=${encodeURIComponent(address)}`;
  const response = await worker.fetch(`http://fixture/cdn-cgi/handler/email?${query}`, {
    method: "POST",
    body: `From: mary@example.com\r\nSubject: logged\r\nMessage-ID: <${hex(12)}@example.com>\r\n\r\nhello\r\n`,
  });
  expect(response.status).toBe(200);
}

/** Sends one line and waits for `text` in what answers it; gives that answer. */
async function say(c: Client, line: string, text: string): Promise<string> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
  return c.received().slice(from);
}

/** An IMAP app past LOGIN. */
async function imap(worker: Fixture, { address }: Person): Promise<Client> {
  const c = await client(worker, "/imap", ADDRESS);
  await c.until("* OK");
  await say(c, `a LOGIN ${address} pw`, "a OK");
  return c;
}

/** A submission app past EHLO. */
async function smtp(worker: Fixture): Promise<Client> {
  const c = await client(worker, "/submit", ADDRESS);
  await say(c, "EHLO x", "250 AUTH");
  return c;
}

const auth = ({ address }: Person) => `AUTH PLAIN ${btoa(`\0${address}\0pw`)}`;

/** Sends one message to these recipients, and gives the answer to its last line. */
async function send(c: Client, from: Person, to: string[]): Promise<string> {
  await say(c, auth(from), "235 Ok");
  await say(c, `MAIL FROM:<${from.address}>`, "250 Ok");
  for (const recipient of to) await say(c, `RCPT TO:<${recipient}>`, "250 Ok");
  await say(c, "DATA", "354");
  return say(c, `From: ${from.address}\r\nSubject: logged\r\n\r\nhello\r\n.`, "\r\n");
}

const arm = (worker: Fixture, at: string) =>
  route(worker, `/fixture/arm?at=${at}&message=${encodeURIComponent(MESSAGE)}`);
const lines = async (worker: Fixture) => (await route(worker, "/fixture/lines")) as unknown[][];

/** Arms one failure, meets it, and gives every line logged once one of them holds `marker`. */
async function met(
  worker: Fixture,
  at: string,
  marker: string,
  meet: () => Promise<unknown>,
): Promise<unknown[][]> {
  await route(worker, "/fixture/clear");
  await arm(worker, at);
  await meet();
  // Some lines come from work nothing waits for; a line that never comes is the runner's timeout to end.
  while (!(await lines(worker)).some((args) => String(args[0]).includes(marker))) {
    await new Promise((resolve) => setTimeout(resolve, 100)); // no-timing: event wait
  }
  await arm(worker, "");
  return lines(worker);
}

const delivery = async (worker: Fixture, { mailbox }: Person) =>
  String(await route(worker, `/fixture/delivery?box=${mailbox}`));

const feature = await loadFeature(new URL("../logs.feature", import.meta.url).pathname);

describeFeature(
  feature,
  ({ Scenario, AfterEachScenario }) => {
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
      "The operator's logs name a failure by its class and never carry a person's data",
      ({ Given, When, Then }) => {
        const people = {
          ping: person(),
          waits: person(),
          unreadable: person(),
          telling: person(),
          revoking: person(),
          pull: person(),
          erase: person(),
          forget: person(),
          session: person(),
          submitForget: person(),
          submitSession: person(),
          kept: person(),
        };
        /** Each path's lines, and the lines it has to have logged, in order. */
        const logged: { lines: unknown[][]; expected: unknown[] }[] = [];

        Given(
          "failures whose error message holds an address, a Message-ID and a subject, at each Cloudflare path that logs a failure",
          async () => {
            worker = await started(Object.values(people));
          },
        );

        When("mail meets each of them", async () => {
          const w = fixture();
          const path = async (
            at: string,
            marker: string,
            meet: () => Promise<unknown>,
            expected: () => unknown[] | Promise<unknown[]>,
          ) => {
            const found = await met(w, at, marker, meet);
            logged.push({ lines: found, expected: await expected() });
          };
          // A session's name is its object's id.
          const naming = (start: string, end: string) =>
            expect.stringMatching(new RegExp(`^${start} [0-9a-f]{64} ${end}$`));

          await path(
            "ping",
            "imap ping failed",
            () => arrive(w, people.ping),
            () => [`imap ping failed for mailbox ${people.ping.mailbox}: RangeError`],
          );
          await path(
            "get",
            "waits for storage",
            () => arrive(w, people.waits),
            async () => [
              `imap mailbox: delivery ${await delivery(w, people.waits)} waits for storage: RangeError`,
            ],
          );
          await path(
            "secret",
            "skipped delivery",
            () => arrive(w, people.unreadable),
            async () => {
              const at = await delivery(w, people.unreadable);
              return [
                `imap mailbox: delivery ${at}: RangeError`,
                `imap mailbox: skipped delivery ${at}: unreadable`,
              ];
            },
          );
          await imap(w, people.telling);
          await path(
            "changed",
            "telling",
            () => arrive(w, people.telling),
            () => [naming("imap mailbox: telling", "failed: RangeError")],
          );
          await imap(w, people.revoking);
          await path(
            "revoked",
            "revoking",
            () => route(w, `/fixture/revoke?box=${people.revoking.mailbox}`),
            () => [naming("imap mailbox: revoking", "failed: RangeError")],
          );
          await path(
            "prepare",
            "pull failed",
            () => route(w, `/fixture/alarm?box=${people.pull.mailbox}`),
            () => ["imap mailbox: pull failed: RangeError"],
          );
          await arrive(w, people.erase);
          const eraser = await imap(w, people.erase);
          await say(eraser, "b SELECT INBOX", "b OK");
          await say(eraser, "c STORE 1 +FLAGS.SILENT (\\Deleted)", "c OK");
          await path(
            "delete",
            "erase failed",
            () => say(eraser, "d EXPUNGE", "d OK"),
            () => ["imap mailbox: erase failed: RangeError"],
          );
          const leaving = await imap(w, people.forget);
          await path(
            "forget",
            "forget failed",
            async () => leaving.ws.close(),
            () => ["imap session: forget failed: RangeError"],
          );
          const selecting = await imap(w, people.session);
          await path(
            "open",
            "session: failed",
            async () => {
              selecting.send("b SELECT INBOX\r\n");
              expect(await selecting.closed).toBe(1011);
            },
            () => ["imap session: failed: RangeError"],
          );
          const quitting = await smtp(w);
          await say(quitting, auth(people.submitForget), "235 Ok");
          await path(
            "forgetSubmission",
            "forget failed",
            () => say(quitting, "QUIT", "221"),
            () => ["submit session: forget failed: RangeError"],
          );
          const entering = await smtp(w);
          await path(
            "registerSubmission",
            "session: failed",
            async () => {
              entering.send(`${auth(people.submitSession)}\r\n`);
              expect(await entering.closed).toBe(1011);
            },
            () => ["submit session: failed: RangeError"],
          );
          const keeping = await smtp(w);
          await path(
            "put-sent",
            "not kept",
            async () =>
              expect(await send(keeping, people.kept, ["mary@example.net"])).toBe("250 Ok\r\n"),
            () => ["submit: not kept: RangeError"],
          );
        });

        Then(
          "each logged line names the error's class, and no line holds the address, the Message-ID or the subject",
          () => {
            expect(logged).toHaveLength(12);
            for (const { lines, expected } of logged) {
              // One string to a call, and nothing else logged on the way.
              expect(lines).toEqual(expected.map((line) => [line]));
              for (const part of PRIVATE) expect(JSON.stringify(lines)).not.toContain(part);
            }
          },
        );
      },
    );

    Scenario(
      "A notice that fails is logged by its class, and the person is still answered",
      ({ Given, When, Then }) => {
        const sean = person();
        let app: Client;
        let reply = "";
        let found: unknown[][] = [];

        Given(
          "a person sending from a mail app, and a notice that fails with an error whose message holds an address",
          async () => {
            worker = await started([sean]);
            app = await smtp(worker);
          },
        );

        When("a refusal makes the session tell the person", async () => {
          found = await met(fixture(), "put-inbox", "no notice", async () => {
            reply = await send(app, sean, ["mary@example.net", "refused@example.net"]);
          });
        });

        Then(
          "the reply is still 250, and the line logged names the error's class and no address",
          () => {
            expect(reply).toBe("250 Ok\r\n");
            expect(found).toEqual([["submit: no notice: RangeError"]]);
          },
        );
      },
    );
  },
  { excludeTags: ["criterion-3"] },
);
