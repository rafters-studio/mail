// Erasing on local workerd (FR-MAIL-053): the real receiving, submission and IMAP Workers and objects.
// @criterion-4 is the real kill, which kill.py shows, so it is left out here by its tag.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { createInterface } from "node:readline";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import WebSocket from "ws";
import { client, type Fixture, route, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;
type Rows = Record<string, unknown>[];
type Outside = { objects: string[]; deliveries: { mailbox: string; blob: string }[] };

const ADDRESS = "198.51.100.1";
const CONFIG = new URL("./fixture/erase.jsonc", import.meta.url);
/** Past the 35 minutes 10 seconds of the window. */
const PAST_WINDOW = 36 * 60_000;
const DAY = 86_400_000;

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

type Person = { mailbox: string; address: string; domain: string };
function person(): Person {
  const mailbox = `mbx-${hex(6)}`;
  const domain = `${hex(6)}.test`;
  return { mailbox, domain, address: `${mailbox}@${domain}` };
}

/** A fresh fixture with the migrations applied and this person in its directory. */
async function started({ mailbox, domain }: Person): Promise<Fixture> {
  const worker = await startFixture(CONFIG, {}, { persist: false });
  const applied = await worker.fetch("http://fixture/fixture/sql", {
    method: "POST",
    body: JSON.stringify([
      ...MIGRATIONS,
      `INSERT INTO mailboxes (id) VALUES ('${mailbox}')`,
      `INSERT INTO domains (name, postmaster, catch_all) VALUES ('${domain}', '${mailbox}', '${mailbox}')`,
      `INSERT INTO addresses (local, domain, mailbox) VALUES ('${mailbox}', '${domain}', '${mailbox}')`,
    ]),
  });
  expect(applied.status).toBe(200);
  return worker;
}

const written = (id: string) =>
  `From: mary@example.com\r\nSubject: erased\r\nDate: Tue, 03 Nov 2026 12:00:00 +0000\r\nMessage-ID: <${id}@example.com>\r\n\r\nbody ${id}\r\n`;

/** Email Routing hands the receiving Worker one message, which pings the mailbox. */
async function arrive(worker: Fixture, to: string, raw: string): Promise<void> {
  const query = `from=mary%40example.com&to=${encodeURIComponent(to)}`;
  const response = await worker.fetch(`http://fixture/cdn-cgi/handler/email?${query}`, {
    method: "POST",
    body: raw,
  });
  expect(response.status).toBe(200);
}

const outside = async (worker: Fixture) => (await route(worker, "/fixture/outside")) as Outside;
const held = async (worker: Fixture, box: string) =>
  (await route(worker, `/fixture/stored?box=${encodeURIComponent(box)}`)) as Record<string, Rows>;
const skew = (worker: Fixture, clock: "mailbox" | "session", ms: number) =>
  route(worker, `/fixture/skew?clock=${clock}&ms=${ms}`);
const runAlarm = (worker: Fixture, box: string) => route(worker, `/fixture/alarm?box=${box}`);

/** Asks until it is true; a wait that never ends is the runner's timeout to end. */
async function until(ready: () => Promise<boolean>): Promise<void> {
  while (!(await ready())) {
    await new Promise((resolve) => setTimeout(resolve, 100)); // no-timing: event wait
  }
}

/**
 * Waits for the runtime clock's next second. createSubmission takes a port for the Date it adds, `now`,
 * and submitObject does not pass its own clock on (#228), so the Date is the runtime's, to the second,
 * and two tries within one second would have the same bytes.
 */
async function nextSecond(): Promise<void> {
  const second = () => Math.floor(Date.now() / 1000);
  const from = second();
  await until(async () => second() !== from);
}

/** Sends one line and waits for `text` in what answers it; gives that answer. */
async function say(c: Client, line: string, text: string): Promise<string> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
  return c.received().slice(from);
}

/** An IMAP app past LOGIN, and past SELECT when asked. */
async function app(
  worker: Fixture,
  { address }: Person,
  then: "logged-in" | "selected",
): Promise<Client> {
  const c = await client(worker, "/imap", ADDRESS);
  await c.until("* OK");
  await say(c, `a LOGIN ${address} pw`, "a OK");
  if (then === "selected") await say(c, "b SELECT INBOX", "b OK");
  return c;
}

/** The mail app flags these and expunges them. */
async function expunge(c: Client, set: string): Promise<void> {
  await say(c, `d STORE ${set} +FLAGS.SILENT (\\Deleted)`, "d OK");
  await say(c, "e EXPUNGE", "e OK");
}

/** The bridge's part: each TCP connection is one WebSocket to the Worker. */
async function bridge(worker: Fixture) {
  const { host } = await worker.url;
  const server = createServer((socket) => {
    const ws = new WebSocket(`ws://${host}/imap`, {
      headers: { authorization: "Bearer fixture-secret", "x-client-address": ADDRESS },
      perMessageDeflate: false,
    });
    const early: Buffer[] = [];
    socket.on("data", (data: Buffer) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
      else early.push(data);
    });
    ws.on("open", () => early.splice(0).forEach((data) => ws.send(data)));
    ws.on("message", (data: Buffer) => socket.write(data));
    ws.on("close", () => socket.end());
    socket.on("close", () => ws.close());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

/** imaplib_client.py, once it has selected INBOX; `fetch` lets it go on and gives what it said. */
async function imaplib(port: number, address: string) {
  const script = new URL("./imaplib_client.py", import.meta.url).pathname;
  const child = spawn("python3", ["-I", script, String(port), address]);
  let errors = "";
  child.stderr.on("data", (data: Buffer) => (errors += data.toString()));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  expect((await lines.next()).value, errors).toBe("ready");
  return {
    fetch: async (): Promise<unknown> => {
      child.stdin.end("\n");
      const { value } = await lines.next();
      if (typeof value !== "string") throw new Error(`imaplib raised: ${errors}`);
      return JSON.parse(value) as unknown;
    },
  };
}

const feature = await loadFeature(new URL("./erase.feature", import.meta.url).pathname);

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
      "A message a person deletes is erased after the window and does not come back",
      ({ Given, When, Then }) => {
        const sean = person();
        const raws = [written("one"), written("two"), written("three")];
        let first: Client;
        let second: Client;

        Given(
          "a mailbox holding three messages, and a second mail app with them in its view and not yet told of any change",
          async () => {
            worker = await started(sean);
            for (const raw of raws) await arrive(worker, sean.address, raw);
            first = await app(worker, sean, "selected");
            second = await app(worker, sean, "selected");
          },
        );

        When(
          "the person expunges two of them in their mail app, and the window passes on the mailbox's clock",
          async () => {
            await expunge(first, "1:2");
            expect((await outside(fixture())).objects).toHaveLength(3);
            await skew(fixture(), "mailbox", PAST_WINDOW);
            await runAlarm(fixture(), sean.mailbox);
          },
        );

        Then(
          "their bytes and rows are gone, the second app's FETCH of one is answered with a tagged NO and its connection stays open, and delivering either again does not bring it back",
          async () => {
            const gone = await outside(fixture());
            expect(gone.objects).toHaveLength(1);
            expect(gone.deliveries).toHaveLength(1);
            expect(await say(second, "f FETCH 1 (BODY.PEEK[])", "f ")).toBe(
              "f NO requested messages no longer exist\r\n",
            );
            expect(await say(second, "g NOOP", "g OK")).toContain("EXPUNGE");
            // The message that was not deleted is now number 1, and whole.
            const kept = String(raws[2]);
            expect(await say(second, "r FETCH 1 (BODY.PEEK[])", "r OK")).toBe(
              `* 1 FETCH (BODY[] {${kept.length}}\r\n${kept})\r\nr OK FETCH completed\r\n`,
            );
            for (const raw of raws.slice(0, 2)) await arrive(fixture(), sean.address, raw);
            await runAlarm(fixture(), sean.mailbox);
            const after = await outside(fixture());
            expect(after.objects).toHaveLength(1);
            expect(after.deliveries).toHaveLength(1);
            expect((await held(fixture(), sean.mailbox))["skipped"]).toEqual([]);
            const fresh = await app(fixture(), sean, "logged-in");
            expect(await say(fresh, "h SELECT INBOX", "h OK")).toContain("* 1 EXISTS");
          },
        );
      },
    );

    Scenario(
      "A real client reads the refusal of an erased message as a NO",
      ({ Given, When, Then }) => {
        const sean = person();
        let python: Awaited<ReturnType<typeof imaplib>>;
        let close: () => void;
        let said: unknown;

        Given(
          "Python's imaplib connected to a server hosting the session, with a message in its view whose bytes are erased",
          async () => {
            worker = await started(sean);
            await arrive(worker, sean.address, written("one"));
            const served = await bridge(worker);
            close = () => served.server.close();
            python = await imaplib(served.port, sean.address);
            await expunge(await app(worker, sean, "selected"), "1");
            await skew(worker, "mailbox", PAST_WINDOW);
            await runAlarm(worker, sean.mailbox);
            expect((await outside(worker)).objects).toEqual([]);
          },
        );

        When("imaplib fetches only that message", async () => {
          said = await python.fetch();
          close();
        });

        Then(
          "imaplib reports NO and raises no other error, and its next command is answered",
          () => {
            expect(said).toEqual({
              fetch: "NO",
              text: "requested messages no longer exist",
              noop: "OK",
            });
          },
        );
      },
    );

    Scenario("An erase stopped partway finishes on its own", ({ Given, When, Then }) => {
      const sean = person();
      const n = 2500;

      Given(
        "a mailbox with 2,500 messages past the window, no session registered and no alarm set",
        async () => {
          worker = await started(sean);
          await route(worker, `/fixture/seed?box=${sean.mailbox}&n=${n}`);
          const response = await worker.fetch(
            `http://fixture/fixture/expunge?box=${sean.mailbox}`,
            {
              method: "POST",
              body: JSON.stringify(Array.from({ length: n }, (_, i) => i + 1)),
            },
          );
          expect(response.status).toBe(200);
          const backdated = `/fixture/backdate?box=${sean.mailbox}&ms=${PAST_WINDOW}`;
          expect(await route(worker, backdated)).toBeNull();
          expect((await held(worker, sean.mailbox))["sessions"]).toEqual([]);
          expect((await outside(worker)).objects).toHaveLength(n);
        },
      );

      When("erasing starts and is stopped by a crash partway", async () => {
        expect(await route(fixture(), `/fixture/crash?box=${sean.mailbox}`)).toBe(true);
        const partway = await outside(fixture());
        // D1's rows of the first batch are gone, and none of its objects.
        expect(partway.deliveries).toHaveLength(n - 500);
        expect(partway.objects).toHaveLength(n);
      });

      Then(
        "it resumes with no call to the mailbox, and ends with no byte and no row of those messages",
        async () => {
          await until(async () => {
            const { objects, deliveries } = await outside(fixture());
            return objects.length === 0 && deliveries.length === 0;
          });
        },
      );
    });

    Scenario(
      "A retention rule keeps a deleted message's bytes until it ends",
      ({ Given, When, Then }) => {
        const sean = person();
        let mail: Client;

        Given("a mailbox with a retention rule that ends after the window", async () => {
          worker = await started(sean);
          await arrive(worker, sean.address, written("one"));
          await route(worker, `/fixture/retain?box=${sean.mailbox}&until=${Date.now() + DAY}`);
          mail = await app(worker, sean, "selected");
        });

        When(
          "the person expunges a message, and the window passes on the mailbox's clock",
          async () => {
            await expunge(mail, "1");
            await skew(fixture(), "mailbox", PAST_WINDOW);
            await runAlarm(fixture(), sean.mailbox);
          },
        );

        Then(
          "a fresh SELECT does not show the message, its bytes are still stored, and they are erased when the rule ends",
          async () => {
            const fresh = await app(fixture(), sean, "logged-in");
            expect(await say(fresh, "f SELECT INBOX", "f OK")).toContain("* 0 EXISTS");
            expect((await outside(fixture())).objects).toHaveLength(1);
            expect((await outside(fixture())).deliveries).toHaveLength(1);
            await skew(fixture(), "mailbox", 2 * DAY);
            await runAlarm(fixture(), sean.mailbox);
            expect(await outside(fixture())).toEqual({ objects: [], deliveries: [] });
          },
        );
      },
    );

    Scenario(
      "Retries from a mail app leave one Sent copy and one notice",
      ({ Given, When, Then }) => {
        const sean = person();
        const sent = `${sean.mailbox}/Sent`;
        // No Date, so submission adds one and each try's bytes differ.
        const message = `From: ${sean.address}\r\nTo: mary@example.net, refused@example.net\r\nSubject: retried\r\nMessage-ID: <retried-${hex(6)}@${sean.domain}>\r\n\r\nhello\r\n`;

        Given("a person's message refused for one of its recipients", async () => {
          worker = await started(sean);
        });

        When("their mail app submits it three times, each try's bytes differing", async () => {
          for (let attempt = 0; attempt < 3; attempt++) {
            await nextSecond();
            const c = await client(fixture(), "/submit", ADDRESS);
            await say(c, "EHLO x", "250 AUTH");
            await say(c, `AUTH PLAIN ${btoa(`\0${sean.address}\0pw`)}`, "235 Ok");
            await say(c, `MAIL FROM:<${sean.address}>`, "250 Ok");
            await say(c, "RCPT TO:<mary@example.net>", "250 Ok");
            await say(c, "RCPT TO:<refused@example.net>", "250 Ok");
            await say(c, "DATA", "354");
            await say(c, `${message}.`, "250 Ok");
            await say(c, "QUIT", "221");
            await c.closed;
          }
          // Three keys for Sent and three for the notice: no two tries had the same bytes.
          const puts = (await route(fixture(), "/fixture/puts")) as string[];
          expect(puts.filter((key) => key.startsWith(`put:${sent}/`))).toHaveLength(3);
          expect(puts).toHaveLength(6);
        });

        Then("their Sent holds one copy, and their INBOX one notice", async () => {
          // The sweep runs on the alarm each skip armed.
          await until(async () => (await outside(fixture())).objects.length === 2);
          for (const box of [sent, sean.mailbox]) {
            await until(async () => (await held(fixture(), box))["skipped"]?.length === 0);
            expect((await held(fixture(), box))["messages"]).toHaveLength(1);
          }
          const { deliveries } = await outside(fixture());
          expect(deliveries.map((row) => row.mailbox).sort()).toEqual([sean.mailbox, sent].sort());
        });
      },
    );

    Scenario(
      "A silent session is logged out, and an idling one is not",
      ({ Given, When, Then }) => {
        const sean = person();
        let silent: Client;
        let idler: Client;

        Given(
          "a mail app's session past LOGIN, and another mail app's session in IDLE",
          async () => {
            worker = await started(sean);
            silent = await app(worker, sean, "logged-in");
            idler = await app(worker, sean, "selected");
          },
        );

        When("30 minutes pass on the sessions' clock with no command from either", async () => {
          // The sessions' clock is set back for each one's last frame, so the runtime's alarm, 30 minutes
          // after it on that clock, is due now.
          await skew(fixture(), "session", -30 * 60_000);
          await say(idler, "c IDLE", "+ idling");
          await say(silent, "n NOOP", "n OK");
        });

        Then("the first is sent BYE and closed, and the idling session stays open", async () => {
          await silent.until("* BYE Autologout\r\n");
          expect(await silent.closed).toBe(1000);
          await skew(fixture(), "session", 0);
          await arrive(fixture(), sean.address, written("one"));
          await idler.until("* 1 EXISTS");
          await say(idler, "DONE", "c OK");
          expect(idler.received()).not.toContain("BYE");
        });
      },
    );
  },
  { excludeTags: ["criterion-4"] },
);
