import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeFeature } from "@amiceli/vitest-cucumber";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import type { ClauseResult } from "../../src/contract.ts";
import { makeEntry } from "../../src/generate.ts";
import type { Entry } from "../../src/login.ts";
import { feature, owns } from "../../../core/tests/feature.ts";
import {
  client,
  type Fixture,
  route,
  startFixture,
} from "../../../cloudflare/tests/workerd/harness.ts";

const FR050 = await feature("FR-MAIL-050");

type Client = Awaited<ReturnType<typeof client>>;
type Timed = { kind: "unknown" | "wrong"; answer: unknown; ms: number };

let worker: Fixture;
let password: string;
let entry: Entry;
beforeAll(async () => {
  ({ password, entry } = await makeEntry("alice", "box-basic"));
  worker = await startFixture(new URL("./fixture/wrangler.jsonc", import.meta.url), {
    MAIL_LOGINS: { type: "plain_text", value: JSON.stringify([entry]) },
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

/** The middle value of a list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? Number.NaN)
    : ((sorted[mid - 1] ?? Number.NaN) + (sorted[mid] ?? Number.NaN)) / 2;
}

/** The list in a new random order. */
function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario("Basic answers the contract, plain", ({ Given, When, Then }) => {
      let path: string;
      let results: ClauseResult[];

      Given("basicStrategy over a list", () => {
        path = "/fixture/contract?wrapped=0";
      });

      When("the contract suite runs in workerd", async () => {
        results = (await route(worker, path)) as ClauseResult[];
      });

      Then("all of its clauses are ok, and every clause did exactly one hash", () => {
        expect(results).toHaveLength(15);
        for (const r of results) expect(r, r.name).toMatchObject({ ok: true, work: 1 });
      });
    });

    Scenario("Basic answers the contract, wrapped", ({ Given, When, Then }) => {
      let path: string;
      let results: ClauseResult[];

      Given(
        "basicStrategy wrapped in limited over the Durable Object limiter, with one limiter address per attempt",
        () => {
          path = "/fixture/contract?wrapped=1";
        },
      );

      When("the contract suite runs in workerd", async () => {
        results = (await route(worker, path)) as ClauseResult[];
      });

      Then("all of its clauses are ok, and every clause did exactly one hash", () => {
        expect(results).toHaveLength(15);
        for (const r of results) expect(r, r.name).toMatchObject({ ok: true, work: 1 });
      });
    });

    Scenario("A generated login works through the real session", ({ Given, When, Then }) => {
      let first: Client;
      let other: Client;
      let answers: { login: string; select: string; fetch: string; wrong: string };

      Given("a list holding one generated entry and a real IMAP session in workerd", async () => {
        await route(worker, "/fixture/seed?mailbox=box-basic");
        first = await client(worker, "/imap", "198.51.100.19");
        other = await client(worker, "/imap", "198.51.100.20");
      });

      When(
        "a client sends LOGIN with the password, SELECT INBOX and FETCH 1 (RFC822), and another client sends LOGIN with a wrong password",
        async () => {
          answers = {
            login: await say(first, "t1", `LOGIN alice ${password}`),
            select: await say(first, "t2", "SELECT INBOX"),
            fetch: await say(first, "t3", "FETCH 1 (RFC822)"),
            wrong: await say(other, "w1", `LOGIN alice ${password}-wrong`),
          };
          for (const c of [first, other]) {
            c.ws.close();
            await c.closed;
          }
        },
      );

      Then(
        "the first client's commands each answer OK and the message arrives, and the other gets NO [AUTHENTICATIONFAILED]",
        () => {
          expect(answers.login).toMatch(/^t1 OK /m);
          expect(answers.select).toMatch(/^t2 OK /m);
          expect(answers.fetch).toMatch(/^t3 OK /m);
          expect(answers.fetch).toContain("hello from the fixture");
          expect(answers.wrong).toMatch(/^w1 NO \[AUTHENTICATIONFAILED\]/m);
        },
      );
    });

    Scenario("No credential reaches stored state", ({ Given, When, Then }) => {
      let state: URL;
      let files: { name: string; bytes: Buffer }[];

      Given("the run of the scenario above", () => {
        state = new URL("./fixture/.wrangler/state/", import.meta.url);
      });

      When("every file under the fixture's stored state is read as bytes", () => {
        files = readdirSync(state, { recursive: true, withFileTypes: true })
          .filter((dirent) => dirent.isFile())
          .map((dirent) => {
            const name = join(dirent.parentPath, dirent.name);
            return { name, bytes: readFileSync(name) };
          });
      });

      Then("neither the password nor the entry's hash appears in any of them", () => {
        expect(files.length, fileURLToPath(state)).toBeGreaterThan(0);
        for (const { name, bytes } of files) {
          expect(bytes.includes(password), name).toBe(false);
          expect(bytes.includes(entry.hash), name).toBe(false);
        }
      });
    });

    Scenario("Wrong guesses stay at the limit under refund", ({ Given, When, Then }) => {
      let racing: string;
      let pairs: string;
      let raced: { correctReached: number; wrongReached: number; hashes: number }[];
      let paired: { wrongReached: number };

      Given(
        "correct and wrong logins at one address through limited over the Durable Object limiter, with each correct login completing and refunding, run two ways on new addresses: three loops of 40 correct and three of 40 wrong together, 5 times, and 30 pairs of one correct then one wrong one after another",
        () => {
          racing = `/fixture/race/mixed?password=${password}`;
          pairs = `/fixture/sequence/pairs?password=${password}`;
        },
      );

      When("they run", async () => {
        raced = [];
        for (let i = 0; i < 5; i += 1) {
          raced.push(
            (await route(worker, racing)) as {
              correctReached: number;
              wrongReached: number;
              hashes: number;
            },
          );
        }
        paired = (await route(worker, pairs)) as { wrongReached: number };
        console.log(`c10 racing wrongReached: ${raced.map((r) => r.wrongReached).join(", ")}`);
      });

      Then(
        "in the racing run at most 10 wrong logins reach the strategy each time, the number of hashes equals the number of logins that reached it, and refused logins hash nothing; and in the run one after another exactly 10 wrong logins reach the strategy",
        () => {
          expect(raced).toHaveLength(5);
          for (const r of raced) {
            expect(r.wrongReached).toBeLessThanOrEqual(10);
            expect(r.hashes).toBe(r.correctReached + r.wrongReached);
          }
          expect(paired.wrongReached).toBe(10);
        },
      );
    });

    Scenario("The limit holds a race, and reconnecting is not refused", ({ Given, When, Then }) => {
      let racing: string;
      let sequence: string;
      let raced: { reached: number; hashes: number }[];
      let passed: unknown;

      Given(
        "50 wrong logins raced at one address, 5 times on new addresses, and 50 correct logins one after another at one address",
        () => {
          racing = `/fixture/race/wrong?password=${password}-wrong`;
          sequence = `/fixture/sequence/correct?password=${password}`;
        },
      );

      When("they run", async () => {
        raced = [];
        for (let i = 0; i < 5; i += 1) {
          raced.push((await route(worker, racing)) as { reached: number; hashes: number });
        }
        passed = await route(worker, sequence);
      });

      Then(
        "exactly 10 of the wrong logins reach the strategy and 10 hash each time, and all 50 correct logins give the mailbox",
        () => {
          expect(raced).toEqual(Array.from({ length: 5 }, () => ({ reached: 10, hashes: 10 })));
          expect(passed).toBe(50);
        },
      );
    });

    Scenario("A limiter refusal looks like a failed login", ({ Given, When, Then }) => {
      let session: Client;
      let answers: string[];

      Given(
        "an address whose 10 attempts in this window were wrong and a real IMAP session from that address",
        async () => {
          await route(worker, `/fixture/burn?address=198.51.100.21&password=${password}-wrong`);
          session = await client(worker, "/imap", "198.51.100.21");
        },
      );

      When("the client sends LOGIN with a correct password three times", async () => {
        answers = [];
        for (const tag of ["r1", "r2", "r3"])
          answers.push(await say(session, tag, `LOGIN alice ${password}`));
        await session.until("* BYE too many failed logins");
        session.ws.close();
        await session.closed;
      });

      Then(
        "each gets NO [AUTHENTICATIONFAILED], and the third is followed by * BYE too many failed logins",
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

    Scenario("An unknown user does the work of a wrong password", ({ Given, When, Then, And }) => {
      let batches: { kind: Timed["kind"]; path: string }[][];
      let runs: Timed[][];

      Given(
        "five batches of 20 unknown-user and 20 wrong-password logins, shuffled together, through the real strategy in workerd, each run inside countHashes",
        () => {
          const wrong = `${password}-wrong`;
          batches = Array.from({ length: 5 }, () =>
            shuffled([
              ...Array.from({ length: 20 }, () => ({
                kind: "unknown" as const,
                path: `/fixture/login?user=nobody&password=${password}`,
              })),
              ...Array.from({ length: 20 }, () => ({
                kind: "wrong" as const,
                path: `/fixture/login?user=alice&password=${wrong}`,
              })),
            ]),
          );
        },
      );

      When("they run", async () => {
        runs = [];
        for (const batch of batches) {
          const timed: Timed[] = [];
          for (const { kind, path } of batch) {
            const start = performance.now(); // no-timing: recorded, never asserted
            const answer = await route(worker, path);
            const ms = performance.now() - start; // no-timing: recorded, never asserted
            timed.push({ kind, answer, ms });
          }
          runs.push(timed);
        }
      });

      Then("every login gives null, and every one of them did the same work, one hash", () => {
        expect(runs).toHaveLength(5);
        for (const run of runs) {
          expect(run).toHaveLength(40);
          for (const { answer } of run) expect(answer).toEqual({ mailbox: null, work: 1 });
        }
      });

      And("each batch's timing gap is printed, and gates nothing", () => {
        for (const [i, run] of runs.entries()) {
          const of = (kind: Timed["kind"]) =>
            median(run.filter((t) => t.kind === kind).map((t) => t.ms));
          const unknown = of("unknown");
          const wrong = of("wrong");
          console.log(
            `c20 batch ${i + 1}: unknown ${unknown.toFixed(2)} ms, wrong ${wrong.toFixed(2)} ms, gap ${((Math.abs(unknown - wrong) / wrong) * 100).toFixed(2)}%`,
          );
        }
      });
    });
  },
  owns(
    "FR-MAIL-050-c1",
    "FR-MAIL-050-c2",
    "FR-MAIL-050-c4",
    "FR-MAIL-050-c5",
    "FR-MAIL-050-c10",
    "FR-MAIL-050-c11",
    "FR-MAIL-050-c13",
    "FR-MAIL-050-c20",
  ),
);
