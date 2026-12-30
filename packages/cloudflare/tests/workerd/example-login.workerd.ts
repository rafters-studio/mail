// The IMAP example as it is, on local workerd and local state: its own worker.ts, wrangler.jsonc,
// schema and add-login.ts, with mail arriving through the receiving example (research 01a2c369).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { client, type Fixture, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;
type Account = { address: string; mailbox: string; password: string };

const ADDRESS = "198.51.100.1";
const EXAMPLE = new URL("../../../../examples/imap/", import.meta.url);
const RECEIVING = new URL("../../../../examples/cloudflare/wrangler.jsonc", import.meta.url);
const PERSON = "person@gitpress.app";
const SUBJECT = "arrived for the account";

const plain = (value: string) => ({ type: "plain_text" as const, value });
const BLOB_SECRET = plain("fixture-blob-secret");

/** Runs one of the example's commands in its own directory, and gives what it printed. */
function run(command: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync(command, args, {
    cwd: fileURLToPath(EXAMPLE),
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const wrangler = (state: string, args: string[]) =>
  run(fileURLToPath(new URL("node_modules/.bin/wrangler", EXAMPLE)), [
    ...args,
    "--local",
    "--persist-to",
    state,
  ]);

/** A fresh local state with both databases' schemas and one account, made by the operator's script. */
function prepared(state: string, address: string, may?: string): Account {
  // One after the other: two at once on one state fail with SQLITE_BUSY.
  wrangler(state, ["d1", "migrations", "apply", "MAIL_DB"]);
  wrangler(state, ["d1", "migrations", "apply", "AUTH_DB"]);
  const printed = run(process.execPath, ["add-login.ts", "--local", "--persist-to", state], {
    LOGIN_ADDRESS: address,
    ...(may === undefined ? {} : { LOGIN_MAY: may }),
  });
  const account = JSON.parse(printed.trim().split("\n").at(-1) ?? "") as Account;
  // Printed once, and in no file of the state it wrote.
  expect(printed.split(account.password)).toHaveLength(2);
  const holding = readdirSync(state, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(account.password));
  expect(holding).toEqual([]);
  return account;
}

/** The receiving example takes one message on this state, and is stopped. */
async function arrive(state: string, to: string): Promise<void> {
  const from = "mary@example.net";
  const receiving = await startFixture(RECEIVING, { BLOB_SECRET }, { persist: state });
  try {
    const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const response = await receiving.fetch(`http://fixture/cdn-cgi/handler/email?${query}`, {
      method: "POST",
      body: `From: ${from}\r\nTo: ${to}\r\nSubject: ${SUBJECT}\r\nDate: Tue, 29 Dec 2026 12:00:00 +0000\r\nMessage-ID: <arrived@example.net>\r\n\r\nhello\r\n`,
    });
    expect(response.status).toBe(200);
  } finally {
    await receiving.dispose();
  }
}

const example = (state: string) =>
  startFixture(
    new URL("wrangler.jsonc", EXAMPLE),
    {
      BLOB_SECRET,
      BRIDGE_SECRET: plain("fixture-secret"),
      BETTER_AUTH_SECRET: plain("fixture-better-auth-secret-of-32-characters"),
    },
    { persist: state },
  );

/** Sends lines and waits for `text` in what answers them. */
async function say(c: Client, line: string, text: string): Promise<void> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
}

/** An IMAP connection, greeted. */
async function imap(worker: Fixture): Promise<Client> {
  const app = await client(worker, "/imap", ADDRESS);
  await app.until("* OK");
  return app;
}

/** A submission connection that has said EHLO. */
async function submission(worker: Fixture): Promise<Client> {
  const app = await client(worker, "/submit", ADDRESS);
  await say(app, "EHLO x", "250 AUTH");
  return app;
}

const auth = (user: string, password: string) => `AUTH PLAIN ${btoa(`\0${user}\0${password}`)}`;

/** The rows of one SELECT on the mail database, read once the Worker has stopped. */
function rows(state: string, select: string): Record<string, unknown>[] {
  const printed = wrangler(state, ["d1", "execute", "MAIL_DB", "--json", "--command", select]);
  const [result] = JSON.parse(printed) as { results: Record<string, unknown>[] }[];
  return result?.results ?? [];
}

const feature = await loadFeature(new URL("./example-login.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario, BeforeEachScenario, AfterEachScenario }) => {
  let state = "";
  let worker: Fixture | null = null;
  BeforeEachScenario(() => {
    state = mkdtempSync(join(tmpdir(), "example-login-"));
  });
  const stop = async (): Promise<void> => {
    await worker?.dispose();
    worker = null;
  };
  AfterEachScenario(async () => {
    await stop();
    rmSync(state, { recursive: true, force: true });
  });
  const running = (): Fixture => {
    if (worker === null) throw new Error("the example has not started");
    return worker;
  };

  Scenario(
    "A person's mail app reads and sends with an app password, and one for reading only cannot send",
    ({ Given, When, Then }) => {
      const to = "someone@example.org";
      let account: Account;
      let readOnly: Account;
      let reader: Client;
      let sender: Client;
      let refused: string;

      Given(
        "the IMAP example running, an account its operator made with the script, and another whose password is for reading only",
        async () => {
          // A mistyped setting stops the script before it writes anything.
          for (const [mistyped, said] of [
            [{ LOGIN_ADDRESS: "person@gitpress@gitpress.app" }, "Set LOGIN_ADDRESS"],
            [{ LOGIN_ADDRESS: PERSON, LOGIN_MAY: "imap,send" }, "Set LOGIN_MAY"],
          ] as const) {
            expect(() => run(process.execPath, ["add-login.ts"], mistyped)).toThrow(said);
          }
          // The operator types the address in capitals.
          account = prepared(state, PERSON.toUpperCase());
          expect(account.address).toBe(PERSON);
          // The quote has to reach SQL as part of the address.
          readOnly = prepared(state, "o'reader@gitpress.app", "imap");
        },
      );

      When(
        "mail arrives for the first account, and a mail app logs in to IMAP and to submission with each account's address and the password the operator was given",
        async () => {
          await arrive(state, account.address);
          worker = await example(state);
          for (const { address, password } of [readOnly, account]) {
            reader = await imap(running());
            // Some apps try the name without its domain first.
            await say(reader, `z LOGIN ${address.split("@")[0]} ${password}`, "z NO");
            await say(reader, `a LOGIN ${address} ${password}`, "a OK");
          }
          const other = await submission(running());
          const from = other.received().length;
          await say(other, auth(readOnly.address, readOnly.password), "\r\n");
          refused = other.received().slice(from);
          sender = await submission(running());
          await say(sender, auth(account.address, account.password), "235 Ok");
        },
      );

      Then(
        "the first account's app reads the mail, and the message it sends is sent and kept in the account's Sent, while the other is let in to IMAP and refused by submission",
        async () => {
          expect(refused).toBe("535 Bad credentials\r\n");
          await say(reader, "b SELECT INBOX", "b OK");
          await say(reader, "c FETCH 1 BODY[]", "c OK");
          expect(reader.received()).toContain(`Subject: ${SUBJECT}`);

          await say(sender, `MAIL FROM:<${account.address}>`, "250 Ok");
          await say(sender, `RCPT TO:<${to}>`, "250 Ok");
          await say(sender, "DATA", "354");
          await say(
            sender,
            `From: ${account.address}\r\nTo: ${to}\r\nSubject: sent by app password\r\nDate: Tue, 29 Dec 2026 12:00:00 +0000\r\nMessage-ID: <sent@gitpress.app>\r\n\r\nhi\r\n.`,
            "250 Ok",
          );
          await stop();
          expect(rows(state, "SELECT recipient, state FROM sends")).toEqual([
            { recipient: to, state: "accepted" },
          ]);
          expect(rows(state, "SELECT mailbox FROM deliveries")).toContainEqual({
            mailbox: `${account.mailbox}/Sent`,
          });
        },
      );
    },
  );
});
