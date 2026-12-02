import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import { z } from "zod";
import { makeEntry } from "../../src/generate.ts";
import type { Entry } from "../../src/login.ts";
import {
  client,
  type Fixture,
  route,
  startFixture,
} from "../../../cloudflare/tests/workerd/harness.ts";

const feature = await loadFeature(new URL("./login.feature", import.meta.url).pathname);

type Client = Awaited<ReturnType<typeof client>>;

// The local trace store keeps each request's URL, so no route is ever sent the entry's password.
const WRONG = "not-the-password";
const racedSchema = z.object({ correctReached: z.number(), wrongReached: z.number() });

let worker: Fixture;
let password: string;
let entry: Entry;
beforeAll(async () => {
  ({ password, entry } = await makeEntry("alice", "box-basic"));
  worker = await startFixture(new URL("./fixture/wrangler.jsonc", import.meta.url), {
    MAIL_LOGINS: { type: "plain_text", value: JSON.stringify([entry]) },
    // The fixture holds the password itself, so no route is sent it.
    FIXTURE_PASSWORD: { type: "plain_text", value: password },
  });
});
afterAll(async () => {
  await worker?.dispose();
});

/** Sends one tagged line and waits for its tagged answer, giving the text that came in for it. */
async function say(c: Client, tag: string, line: string): Promise<string> {
  const from = c.received().length;
  c.send(`${tag} ${line}\r\n`);
  await c.until(`${tag} `, from);
  const at = c.received().indexOf(`${tag} `, from);
  await c.until("\r\n", at);
  return c.received().slice(from);
}

/** One mail app at an address: it sends each line in turn, closes, and gives the answers. */
async function mailApp(address: string, lines: string[]): Promise<string[]> {
  const c = await client(worker, "/imap", address);
  const answers: string[] = [];
  for (const [i, line] of lines.entries()) answers.push(await say(c, `t${i + 1}`, line));
  c.ws.close();
  await c.closed;
  return answers;
}

/** A mail app that logs in with the entry's password, selects INBOX and fetches the message. */
const read = (address: string): Promise<string[]> =>
  mailApp(address, [`LOGIN alice ${password}`, "SELECT INBOX", "FETCH 1 (RFC822)"]);

describeFeature(feature, ({ Scenario }) => {
  Scenario("A mail app logs in with a generated password", ({ Given, When, Then }) => {
    let answers: string[];

    Given(
      "a login list in a platform secret holding one generated entry, and a mailbox with one message",
      async () => {
        await route(worker, "/fixture/seed?mailbox=box-basic");
      },
    );

    When(
      "a mail app logs in with that entry's password, selects INBOX and fetches the message",
      async () => {
        answers = await read("198.51.100.19");
      },
    );

    Then("each command is answered OK, and the message arrives", () => {
      expect(answers).toHaveLength(3);
      for (const [i, answer] of answers.entries()) {
        expect(answer).toMatch(new RegExp(`^t${i + 1} OK `, "m"));
      }
      expect(answers[2]).toContain("hello from the fixture");
    });
  });

  Scenario("A wrong password and an unknown user are refused alike", ({ Given, When, Then }) => {
    let logins: string[];
    let answers: string[];

    Given("a login list holding one generated entry", () => {
      logins = [`LOGIN alice ${WRONG}`, `LOGIN nobody ${WRONG}`];
    });

    When(
      "one mail app logs in with a wrong password, and another as a user the list does not hold",
      async () => {
        answers = [];
        for (const login of logins) answers.push(...(await mailApp("198.51.100.20", [login])));
      },
    );

    Then("both are answered NO [AUTHENTICATIONFAILED], in the same words", () => {
      expect(answers).toHaveLength(2);
      const [wrong, unknown] = answers.map((answer) => /^t1 .*$/m.exec(answer)?.[0]);
      expect(wrong).toMatch(/^t1 NO \[AUTHENTICATIONFAILED\]/);
      expect(unknown).toBe(wrong);
    });
  });

  Scenario("No credential reaches stored state", ({ Given, When, Then }) => {
    let files: { name: string; bytes: Buffer }[];

    Given("a mail app that has logged in and read a message", async () => {
      await route(worker, "/fixture/seed?mailbox=box-basic");
      expect((await read("198.51.100.19"))[2]).toContain("hello from the fixture");
    });

    When("every file of the Worker's stored state is read", () => {
      const state = new URL("./fixture/.wrangler/state/", import.meta.url);
      files = readdirSync(state, { recursive: true, withFileTypes: true })
        .filter((dirent) => dirent.isFile())
        .map((dirent) => {
          const name = join(dirent.parentPath, dirent.name);
          return { name, bytes: readFileSync(name) };
        });
    });

    Then("neither the password nor the entry's hash is in any of them", () => {
      expect(files.length).toBeGreaterThan(0);
      for (const { name, bytes } of files) {
        expect(bytes.includes(password), name).toBe(false);
        expect(bytes.includes(entry.hash), name).toBe(false);
      }
    });
  });

  Scenario("Wrong guesses from one address stop at 10", ({ Given, When, Then }) => {
    let race: string;
    let raced: unknown;

    Given("the limit of 10 attempts per client address in a 5-minute window", () => {
      race = `/fixture/race/wrong?password=${WRONG}`;
    });

    When("50 wrong logins race from one address", async () => {
      raced = await route(worker, race);
    });

    Then("exactly 10 reach the password check, and the rest are refused without a hash", () => {
      expect(raced).toEqual({ reached: 10, hashes: 10 });
    });
  });

  Scenario("A mail app that reconnects often is never refused", ({ Given, When, Then }) => {
    let address: string;
    let answers: string[];

    Given("the same limit", () => {
      address = "198.51.100.22";
    });

    When(
      "a mail app connects and logs in correctly 50 times, one session after another, from one address",
      async () => {
        answers = [];
        for (let i = 0; i < 50; i += 1) {
          answers.push(...(await mailApp(address, [`LOGIN alice ${password}`])));
        }
      },
    );

    Then("all 50 are logged in", () => {
      expect(answers).toHaveLength(50);
      for (const answer of answers) expect(answer).toMatch(/^t1 OK /m);
    });
  });

  Scenario("A refused address sees a failed login", ({ Given, When, Then }) => {
    const address = "198.51.100.21";
    let session: Client;
    let answers: string[];

    Given("an address whose 10 attempts in this window were wrong", async () => {
      await route(worker, `/fixture/burn?address=${address}&password=${WRONG}`);
    });

    When("a mail app at that address logs in with the correct password three times", async () => {
      session = await client(worker, "/imap", address);
      answers = [];
      for (const tag of ["r1", "r2", "r3"]) {
        answers.push(await say(session, tag, `LOGIN alice ${password}`));
      }
      await session.until("* BYE too many failed logins");
      session.ws.close();
      await session.closed;
    });

    Then(
      'each is answered NO [AUTHENTICATIONFAILED], and the third is followed by "* BYE too many failed logins"',
      () => {
        for (const [i, answer] of answers.entries()) {
          expect(answer).toMatch(new RegExp(`^r${i + 1} NO \\[AUTHENTICATIONFAILED\\]`, "m"));
        }
        expect(session.received()).toMatch(
          /r3 NO \[AUTHENTICATIONFAILED\][^\r\n]*\r\n\* BYE too many failed logins/,
        );
      },
    );
  });

  Scenario("Correct logins do not buy a guesser more tries", ({ Given, When, Then }) => {
    let race: string;
    let raced: { correctReached: number; wrongReached: number };

    Given("the prebuilt login behind the limiter on local workerd", () => {
      race = "/fixture/race/mixed?correct=120&wrong=120";
    });

    When("correct and wrong logins arrive together from one address", async () => {
      raced = racedSchema.parse(await route(worker, race));
    });

    Then("no more than 10 wrong logins reach the password check in the window", () => {
      expect(raced.correctReached).toBeGreaterThan(0);
      expect(raced.wrongReached).toBeLessThanOrEqual(10);
    });
  });
});
