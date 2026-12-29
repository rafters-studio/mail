// Revoking on local workerd (research 01a1a4c4 and 01a1ae1d): the real session, mailbox and submission
// objects, each session evicted with workerd's evict after its last reply was read.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import WebSocket from "ws";
import { client, evictSession, type Fixture, route, startFixture } from "./harness.ts";

type Client = Awaited<ReturnType<typeof client>>;
type Made = { kind: "imap" | "submit"; id: string };

const ADDRESS = "198.51.100.1";
const hex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** The fixture's counts: constructor runs by session object, revokes that reached a silent one, messages handed over. */
async function counts(worker: Fixture): Promise<Record<string, number>> {
  const value = await route(worker, "/fixture/stats");
  if (typeof value !== "object" || value === null) throw new Error("counts are not an object");
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, Number(v)]));
}

/** A mailbox of its own, and a user who can log in to it. */
async function account(worker: Fixture, mailbox = `box-${hex(4)}`) {
  const user = `user-${hex(4)}@fixture.test`;
  const password = `pw-${hex(4)}`;
  await route(worker, `/fixture/put?user=${user}&password=${password}&mailbox=${mailbox}`);
  return { mailbox, user, password };
}

/** Sends one line and waits for `text` in what answers it. */
async function say(c: Client, line: string, text: string): Promise<void> {
  const from = c.received().length;
  c.send(`${line}\r\n`);
  await c.until(text, from);
}

/** What `open` connects, and the session objects it made, evicted once `open` has read their last reply. */
async function evicted<T>(
  worker: Fixture,
  open: () => Promise<T>,
): Promise<{ opened: T; made: Made[] }> {
  const before = await counts(worker);
  const opened = await open();
  const made = Object.keys(await counts(worker))
    .filter((key) => !(key in before))
    .flatMap((key): Made[] => {
      const [kind, id] = key.split(":");
      return (kind === "imap" || kind === "submit") && id !== undefined ? [{ kind, id }] : [];
    });
  for (const { kind, id } of made) await evictSession(worker, kind, id);
  return { opened, made };
}

/** An IMAP client past its greeting. */
async function imapGreeted(worker: Fixture): Promise<Client> {
  const c = await client(worker, "/imap", ADDRESS);
  await c.until("* OK");
  return c;
}

/** An IMAP client past LOGIN, and past SELECT and IDLE when asked. */
async function imap(
  worker: Fixture,
  { user, password }: { user: string; password: string },
  then: "select" | "idle" | "none",
): Promise<Client> {
  const c = await imapGreeted(worker);
  await say(c, `a LOGIN ${user} ${password}`, "a OK");
  if (then === "none") return c;
  await say(c, "b SELECT INBOX", "b OK");
  if (then === "idle") await say(c, "c IDLE", "+ idling");
  return c;
}

/** A submission client past EHLO. */
async function submitGreeted(worker: Fixture): Promise<Client> {
  const c = await client(worker, "/submit", ADDRESS);
  await say(c, "EHLO x", "250 AUTH");
  return c;
}

const auth = ({ user, password }: { user: string; password: string }) =>
  `AUTH PLAIN ${btoa(`\0${user}\0${password}`)}`;

const feature = await loadFeature(new URL("./revoke.feature", import.meta.url).pathname);

describeFeature(feature, ({ BeforeAllScenarios, AfterAllScenarios, Scenario }) => {
  let started: Fixture | null = null;
  const fixture = (): Fixture => {
    if (started === null) throw new Error("the fixture has not started");
    return started;
  };

  BeforeAllScenarios(async () => {
    started = await startFixture(new URL("./fixture/wrangler.jsonc", import.meta.url));
  });
  AfterAllScenarios(async () => {
    await started?.dispose();
  });

  Scenario("Whoever runs mail revokes a mailbox", ({ Given, When, Then }) => {
    let mailbox: string;
    let clients: Client[];
    let result: unknown;

    Given(
      "a mailbox with a selected session, an idling session, a logged-in unselected session and another password's session",
      async () => {
        const worker = fixture();
        const first = await account(worker);
        const second = await account(worker, first.mailbox);
        mailbox = first.mailbox;
        const { opened, made } = await evicted(worker, async () => [
          await imap(worker, first, "select"),
          await imap(worker, first, "idle"),
          await imap(worker, first, "none"),
          await imap(worker, second, "select"),
        ]);
        expect(made).toHaveLength(4);
        clients = opened;
      },
    );

    When("whoever runs mail revokes the mailbox", async () => {
      result = await route(fixture(), `/fixture/revoke?mailbox=${mailbox}`);
    });

    Then(
      "every session is told BYE and closed, and the revoke reports how many it told and closed",
      async () => {
        for (const c of clients) {
          await c.until("* BYE credential revoked");
          await c.closed;
        }
        expect(result).toEqual({ told: 4, closed: 4, failed: 0 });
      },
    );
  });

  Scenario("A mailbox is revoked while its mail app is sending", ({ Given, When, Then }) => {
    let mailbox: string;
    let app: Client;
    let handed: number | undefined;

    Given(
      "a submission session logged in to the mailbox, partway through receiving a message",
      async () => {
        const worker = fixture();
        const login = await account(worker);
        mailbox = login.mailbox;
        handed = (await counts(worker))["handed"];
        // Evicted once logged in, not inside the message: a message's lines are never saved.
        const { opened, made } = await evicted(worker, async () => {
          const c = await submitGreeted(worker);
          await say(c, auth(login), "235 Ok");
          return c;
        });
        expect(made).toHaveLength(1);
        app = opened;
        await say(app, `MAIL FROM:<${login.user}>`, "250 Ok");
        await say(app, "RCPT TO:<someone@example.com>", "250 Ok");
        // One frame, so the 354 is sent only after the session has received the message's first lines.
        await say(app, `DATA\r\nFrom: ${login.user}\r\nSubject: partway\r\n\r\npart`, "354");
      },
    );

    When("the mailbox is revoked", async () => {
      await route(fixture(), `/fixture/revoke?mailbox=${mailbox}`);
    });

    Then("the session is closed, and the message is not sent", async () => {
      await app.until("421 Credential revoked");
      await app.closed;
      // The fixture's state outlives a run, so the count is compared and not read as zero.
      expect((await counts(fixture()))["handed"]).toBe(handed);
    });
  });

  Scenario(
    "A mail app whose session cannot be registered is not logged in",
    ({ Given, When, Then }) => {
      let login: Awaited<ReturnType<typeof account>>;
      let apps: Client[];

      Given("a mailbox that rejects a registration", async () => {
        login = await account(fixture());
        await route(fixture(), `/fixture/mark?as=reject&mailbox=${login.mailbox}`);
      });

      When(
        "a mail app logs in over IMAP, and over submission, with a correct password",
        async () => {
          const worker = fixture();
          const { opened, made } = await evicted(worker, async () => [
            await imapGreeted(worker),
            await submitGreeted(worker),
          ]);
          expect(made).toHaveLength(2);
          apps = opened;
          const [overImap, overSubmission] = opened;
          overImap?.send(`a LOGIN ${login.user} ${login.password}\r\n`);
          overSubmission?.send(`${auth(login)}\r\n`);
        },
      );

      Then("neither is logged in", async () => {
        expect(apps).toHaveLength(2);
        for (const app of apps) {
          await app.closed;
          expect(app.received()).not.toContain("a OK");
          expect(app.received()).not.toContain("235");
        }
      });
    },
  );

  Scenario("New mail reaches the sessions registered with a mailbox", ({ Given, When, Then }) => {
    let mailbox: string;
    let idling: Client;
    let unselected: Client;

    Given("a mailbox with an idling IMAP session and a logged-in unselected one", async () => {
      const worker = fixture();
      const login = await account(worker);
      mailbox = login.mailbox;
      const { opened, made } = await evicted(worker, async () => ({
        idling: await imap(worker, login, "idle"),
        unselected: await imap(worker, login, "none"),
      }));
      expect(made).toHaveLength(2);
      ({ idling, unselected } = opened);
    });

    When("new mail arrives", async () => {
      await route(fixture(), `/fixture/arrive?mailbox=${mailbox}`);
    });

    Then("the idling session is told, and neither session is closed", async () => {
      await idling.until("* 1 EXISTS");
      // An open session still answers: a close first would reject these.
      await say(idling, "DONE", "c OK");
      await say(unselected, "n NOOP", "n OK");
      for (const c of [idling, unselected]) {
        expect(c.ws.readyState).toBe(WebSocket.OPEN);
        c.ws.close();
        await c.closed;
      }
    });
  });

  Scenario("A session that does not answer a revoke is told again", ({ Given, When, Then }) => {
    let mailbox: string;
    let silent: Made;
    let clients: Client[];
    let first: unknown;

    Given(
      "a mailbox with one registered session that never answers and one that answers",
      async () => {
        const worker = fixture();
        const login = await account(worker);
        mailbox = login.mailbox;
        const quiet = await evicted(worker, () => imap(worker, login, "none"));
        const answering = await evicted(worker, () => imap(worker, login, "none"));
        const [made] = quiet.made;
        if (made === undefined) throw new Error("no session object was made");
        silent = made;
        await route(worker, `/fixture/mark?as=silent&id=${silent.id}`);
        clients = [quiet.opened, answering.opened];
      },
    );

    When("whoever runs mail revokes the mailbox, and later revokes it again", async () => {
      first = await route(fixture(), `/fixture/revoke?mailbox=${mailbox}`);
      await route(fixture(), `/fixture/revoke?mailbox=${mailbox}`);
    });

    Then(
      "the first revoke counts the silent session as failed, and the second tells it again",
      async () => {
        expect(first).toEqual({ told: 2, closed: 1, failed: 1 });
        expect((await counts(fixture()))[`told:${silent.id}`]).toBe(2);
        for (const c of clients) {
          c.ws.close();
          await c.closed;
        }
      },
    );
  });
});
