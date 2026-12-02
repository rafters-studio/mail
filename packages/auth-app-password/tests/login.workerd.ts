import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import {
  client,
  type Fixture,
  route,
  startFixture,
} from "../../cloudflare/tests/workerd/harness.ts";

const feature = await loadFeature(new URL("./login.feature", import.meta.url).pathname);

type Client = Awaited<ReturnType<typeof client>>;

const WRONG = "not-the-password";
/** A route's JSON, narrowed to the number it gives. */
function num(value: unknown): number {
  if (typeof value !== "number") throw new Error(`not a number: ${JSON.stringify(value)}`);
  return value;
}
/** A route's JSON, narrowed to `{ reached }`. */
function reachedOf(value: unknown): number {
  if (typeof value !== "object" || value === null || !("reached" in value)) {
    throw new Error(`no reached in ${JSON.stringify(value)}`);
  }
  return num(value.reached);
}

let worker: Fixture;
beforeAll(async () => {
  worker = await startFixture(new URL("./fixture/wrangler.jsonc", import.meta.url));
});
afterAll(async () => {
  await worker?.dispose();
});

const hex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** An address no earlier run used, since the limiter's counts outlive a run in the fixture's stored state. */
const freshAddress = (): string => [...crypto.getRandomValues(new Uint8Array(4))].join(".");

/** A person: an email, which is their mailbox, and an app password kept by the verify call. */
async function person(send = false) {
  const email = `${hex(4)}@fixture.test`;
  const password = `pw-${hex(8)}`;
  await route(worker, `/fixture/put?email=${email}&password=${password}&send=${send ? 1 : 0}`);
  await route(worker, `/fixture/seed?mailbox=${email}`);
  return { email, password };
}

/** Sends one tagged line and waits for its tagged answer, giving the text that came in for it. */
async function say(c: Client, tag: string, line: string): Promise<string> {
  const from = c.received().length;
  c.send(`${tag} ${line}\r\n`);
  await c.until(`${tag} `, from);
  const at = c.received().indexOf(`${tag} `, from);
  await c.until("\r\n", at);
  return c.received().slice(from);
}

/** Sends one untagged line and waits for `text` in what answers it, giving that answer's text. */
async function sayLine(c: Client, line: string, text: string): Promise<string> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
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

const reads = async (): Promise<number> => num(await route(worker, "/fixture/reads"));

describeFeature(feature, ({ Scenario }) => {
  Scenario("A person's mail app logs in with an app password", ({ Given, When, Then }) => {
    let who: Awaited<ReturnType<typeof person>>;
    let answers: string[];

    Given("a person with a mailbox and an app password allowed to read", async () => {
      who = await person();
    });

    When("their mail app logs in over IMAP with their address and that password", async () => {
      answers = await mailApp(freshAddress(), [
        `LOGIN ${who.email} ${who.password}`,
        "SELECT INBOX",
        "FETCH 1 (RFC822)",
      ]);
    });

    Then("it is logged in to that person's mailbox", () => {
      expect(answers).toHaveLength(3);
      for (const [i, answer] of answers.entries()) {
        expect(answer).toMatch(new RegExp(`^t${i + 1} OK `, "m"));
      }
      expect(answers[2]).toContain("hello from the fixture");
    });
  });

  Scenario(
    "A wrong password and an unknown address get the same answer",
    ({ Given, When, Then }) => {
      let who: Awaited<ReturnType<typeof person>>;
      let answers: { line: string | undefined; reads: number }[];

      Given("a person with a mailbox and an app password", async () => {
        who = await person();
      });

      When("a client logs in with a wrong password, and with an address no one has", async () => {
        answers = [];
        for (const user of [who.email, `${hex(4)}@nobody.test`]) {
          const before = await reads();
          const [answer] = await mailApp(freshAddress(), [`LOGIN ${user} ${WRONG}`]);
          answers.push({
            line: /^t1 .*$/m.exec(answer ?? "")?.[0],
            reads: (await reads()) - before,
          });
        }
      });

      Then(
        "both are answered NO [AUTHENTICATIONFAILED], in the same words, after the same number of reads",
        () => {
          const [wrong, unknown] = answers;
          expect(wrong?.line).toMatch(/^t1 NO \[AUTHENTICATIONFAILED\]/);
          expect(unknown?.line).toBe(wrong?.line);
          expect(wrong?.reads).toBe(1);
          expect(unknown?.reads).toBe(wrong?.reads);
        },
      );
    },
  );

  Scenario("An app password for reading cannot send", ({ Given, When, Then }) => {
    let who: Awaited<ReturnType<typeof person>>;
    let c: Client;
    let answer: string;

    Given("a person whose app password is allowed to read only", async () => {
      who = await person(false);
    });

    When("their mail app logs in to submission with it", async () => {
      c = await client(worker, "/submit", freshAddress());
      await sayLine(c, "EHLO x", "250 AUTH");
      answer = await sayLine(c, `AUTH PLAIN ${btoa(`\0${who.email}\0${who.password}`)}`, "535 ");
    });

    Then("the login is refused", () => {
      expect(answer).toMatch(/^535 /m);
      expect(answer).not.toMatch(/^235 /m);
      c.ws.close();
    });
  });

  Scenario("A revoked app password stops working at once", ({ Given, When, Then }) => {
    let who: Awaited<ReturnType<typeof person>>;
    let answers: string[];

    Given("a person's mail app logged in with an app password", async () => {
      who = await person();
      const [first] = await mailApp(freshAddress(), [`LOGIN ${who.email} ${who.password}`]);
      expect(first).toMatch(/^t1 OK /m);
    });

    When("the person revokes that password, and the app logs in again", async () => {
      await route(worker, `/fixture/revoke?email=${who.email}`);
      answers = await mailApp(freshAddress(), [`LOGIN ${who.email} ${who.password}`]);
    });

    Then("the login is refused", () => {
      expect(answers[0]).toMatch(/^t1 NO \[AUTHENTICATIONFAILED\]/m);
    });
  });

  Scenario(
    "Someone guessing is cut off, and a person's own mail app is not",
    ({ Given, When, Then }) => {
      let who: Awaited<ReturnType<typeof person>>;
      let guessed: { first: number; eleventh: number };
      let answers: string[];

      Given("the limiter around the login", async () => {
        who = await person();
      });

      When(
        "one address sends 10 wrong logins, and a mail app logs in correctly 50 times, one after another",
        async () => {
          const address = freshAddress();
          const own = freshAddress();
          const guess = async (count: number): Promise<number> =>
            reachedOf(
              await route(
                worker,
                `/fixture/guess?email=${who.email}&address=${address}&count=${count}`,
              ),
            );
          guessed = { first: await guess(10), eleventh: await guess(1) };
          answers = [];
          for (let i = 0; i < 50; i += 1) {
            answers.push(...(await mailApp(own, [`LOGIN ${who.email} ${who.password}`])));
          }
        },
      );

      Then(
        "the 11th wrong login never reaches the check, and all 50 correct logins succeed",
        () => {
          expect(guessed).toEqual({ first: 10, eleventh: 0 });
          expect(answers).toHaveLength(50);
          for (const answer of answers) expect(answer).toMatch(/^t1 OK /m);
        },
      );
    },
  );

  Scenario("Auth being down is not a wrong password", ({ Given, When, Then }) => {
    let who: Awaited<ReturnType<typeof person>>;
    let c: Client;
    let code: number;

    Given("a verify call that fails", async () => {
      who = await person();
      await route(worker, "/fixture/down?on=1");
    });

    When("a mail app logs in", async () => {
      c = await client(worker, "/imap", freshAddress());
      c.send(`t1 LOGIN ${who.email} ${who.password}\r\n`);
      code = await c.closed;
      await route(worker, "/fixture/down?on=0");
    });

    Then("the login is rejected as unavailable, and never answered as a wrong password", () => {
      expect(c.received()).not.toContain("AUTHENTICATIONFAILED");
      expect(c.received()).not.toMatch(/^t1 (OK|NO)/m);
      expect(code).not.toBe(1000);
    });
  });
});
