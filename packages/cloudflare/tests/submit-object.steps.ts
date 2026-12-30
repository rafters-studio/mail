// What a person sending from a mail app does, through the submission object (form 01a19de8): each
// scenario is a whole send over a connection's frames, on the real send log, directory and mailbox
// objects on node:sqlite, with a binding that records what it is handed.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect, vi } from "vite-plus/test";
import { binary } from "../../core/src/read/index.ts";
import { clock } from "./clock.ts";
import { gate, login, MAILBOX, UpgradeResponse, USER } from "./imap-world.ts";
import { submitWorld } from "./submit-world.ts";

type World = ReturnType<typeof submitWorld>;
type Client = Awaited<ReturnType<World["connect"]>>;

const T = Date.parse("2026-11-02T12:00:00.000Z");
const OK = "250 Ok\r\n";
const HEAD = `From: ${USER}\r\nSubject: Hi\r\n\tthere\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\n\r\n`;
const MESSAGE = `${HEAD}body\r\n`;
const ENVELOPE = (to: string[]) =>
  `MAIL FROM:<${USER}>\r\n${to.map((address) => `RCPT TO:<${address}>\r\n`).join("")}DATA\r\n`;

/** One whole send on a logged-in connection, and the reply to its message. */
async function send(client: Client, to: string[], message = MESSAGE): Promise<string> {
  await client.frame(ENVELOPE(to));
  const before = client.text().length;
  await client.frame(`${message}.\r\n`);
  return client.text(before);
}

/** A world whose provider answers by the recipient's name: refused for good or the first time, no answer, or accepted. */
function named(): World {
  const w = submitWorld();
  w.email.answer = (to) => {
    if (to.startsWith("refused@")) return { code: "E_RECIPIENT_SUPPRESSED", message: "no" };
    if (to.startsWith("lost@")) return new Error("connection lost");
    if (to.startsWith("later@") && w.handed.filter((message) => message.to === to).length === 1)
      return { code: "E_RATE_LIMIT_EXCEEDED", message: "later" };
    return { messageId: `cf-${to}` };
  };
  return w;
}

/** The notices delivered to the person's mailbox, as binary text. */
const notices = (w: World): string[] =>
  w
    .rows(`SELECT blob FROM deliveries WHERE via = 'notice' AND mailbox = '${MAILBOX}'`)
    .map((row) => binary(w.blobs.get(String(row["blob"])) ?? new Uint8Array()));

const SUBMIT = await loadFeature(new URL("./submit-object.feature", import.meta.url).pathname);

describeFeature(SUBMIT, ({ Scenario, BeforeEachScenario, AfterEachScenario }) => {
  BeforeEachScenario(() => {
    vi.stubGlobal("Response", UpgradeResponse);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  AfterEachScenario(() => {
    clock.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  Scenario("A failure after the reply reaches the person as mail", ({ Given, When, Then }) => {
    let w: World;
    let client: Client;

    Given("a person logged in to the submission session", async () => {
      w = named();
      client = await w.loggedIn();
    });

    When("they send two messages and one recipient is refused each time", async () => {
      const to = ["a@x.example", "refused@x.example"];
      expect(await send(client, to)).toBe(OK);
      expect(await send(client, to, `${HEAD}another\r\n`)).toBe(OK);
    });

    Then("a notice of each, naming that recipient, arrives in their mailbox", async () => {
      expect(await w.uids(MAILBOX)).toBe(2);
      for (const notice of notices(w)) {
        expect(notice).toContain("Subject: Not delivered: Hi there");
        expect(notice).toContain("refused@x.example");
        expect(notice).not.toContain("a@x.example");
      }
    });
  });

  Scenario("Mail keeps what a person sent", ({ Given, When, Then }) => {
    let w: World;

    Given("a person who has sent a message before, and their mail app", async () => {
      w = submitWorld();
      await send(await w.loggedIn(), ["a@x.example"], `${HEAD}earlier\r\n`);
    });

    When(
      "the app sends a message the provider accepts, the object is stopped before it finishes keeping it, and the app sends the same bytes again",
      async () => {
        const { put } = w.r2;
        const keeping = gate();
        // Stopped: its first step of keeping begins and never ends, as an object that is gone leaves it.
        w.r2.put = () => {
          keeping.open();
          return new Promise(() => {});
        };
        const first = await w.loggedIn();
        await first.frame(ENVELOPE(["a@x.example"]));
        void first.frame(`${MESSAGE}.\r\n`);
        await keeping.promise;
        w.r2.put = put;
        expect(await send(await w.loggedIn(), ["a@x.example"])).toBe(OK);
      },
    );

    Then("the person's Sent holds one copy of each message", async () => {
      expect(await w.uids(`${MAILBOX}/Sent`)).toBe(2);
      expect([...w.blobs.values()].map(binary).filter((m) => m.includes(MESSAGE))).toHaveLength(1);
      expect(w.handed).toHaveLength(2);
      // The stopped object's copy was never there to read, so nothing told Sent of it.
      expect(w.pings).toEqual([`name:${MAILBOX}/Sent`, `name:${MAILBOX}/Sent`]);
    });
  });

  Scenario("A retry is answered from the send log", ({ Given, When, Then }) => {
    const to = ["lost@x.example", "a@x.example", "refused@x.example", "later@x.example"];
    let w: World;
    let again: string[];

    Given(
      "a message already sent once, its recipients held as accepted, refused for good, refused for now and unknown",
      async () => {
        clock.set(T);
        w = named();
        expect(await send(await w.loggedIn(), to)).toBe(OK);
        // Past the 900 seconds in which an unknown row may belong to an attempt still running.
        clock.advance(900_000);
      },
    );

    When("the mail app sends the same bytes again, and then once more", async () => {
      again = [await send(await w.loggedIn(), to), await send(await w.loggedIn(), to)];
    });

    Then(
      "only the one refused for now is sent to again, the others are answered from what the send log holds, their Sent holds one copy, and each new set of failures is told once",
      async () => {
        expect(again).toEqual([OK, OK]);
        expect(w.handed.map((message) => message.to)).toEqual([...to, "later@x.example"]);
        expect(await w.uids(`${MAILBOX}/Sent`)).toBe(1);
        const stored = [...w.blobs.keys()].filter((key) => key.startsWith(`${MAILBOX}/Sent/`));
        expect(stored).toHaveLength(1);
        // The first retry reaches one more, so its notice is another message; the second names the
        // same failures again, so its notice is the same one.
        expect(await w.uids(MAILBOX)).toBe(2);
        for (const notice of notices(w)) {
          expect(notice).toContain("- lost@x.example\r\n- refused@x.example\r\n");
          expect(notice).toContain("lost@x.example: may not have gone");
          expect(notice).not.toContain("a@x.example");
        }
      },
    );
  });

  Scenario("A mail app sends a message, pausing partway through", ({ Given, When, Then }) => {
    let w: World;
    let client: Client;
    let reply: string;

    Given("the Worker in front with the submission path, and a mail app logged in", async () => {
      clock.set(T);
      w = submitWorld();
      client = await w.connect(true);
      expect(client.response.status).toBe(101);
      expect(client.text()).toBe("220 smtp.example ESMTP\r\n");
      const auth = `AUTH PLAIN ${btoa(`\0${USER}\0correct horse`)}\r\n`;
      // The first try finds the login service down, which lets nobody in.
      login.mockRejectedValueOnce(new Error("the login service is down"));
      await client.frame(auth);
      expect(client.text().split("\r\n").at(-2)).toMatch(/^454 /);
      await client.frame(auth);
      expect(client.text().endsWith("235 Ok\r\n")).toBe(true);
      expect(login).toHaveBeenLastCalledWith(USER, "correct horse", "203.0.113.9");
    });

    When("the app sends a message and pauses 12 seconds partway through its data", async () => {
      const started = vi.spyOn(globalThis, "setInterval");
      await client.frame(ENVELOPE(["a@x.example"]));
      await client.frame(`${HEAD}before the pause\r\n`);
      // The pause: the clock moves, and the timer the object holds while in data runs, as it would.
      clock.advance(12_000);
      expect(started).toHaveBeenCalled();
      for (const [run] of started.mock.calls) run();
      const before = client.text().length;
      await client.frame("after the pause\r\n.\r\n");
      reply = client.text(before);
    });

    Then("the message is accepted whole", () => {
      expect(reply).toBe(OK);
      expect(w.handed).toHaveLength(1);
      expect(w.handed[0]?.raw).toContain(`${HEAD}before the pause\r\nafter the pause\r\n`);
    });
  });

  Scenario(
    "A silent submission session is closed, and a busy one is not",
    ({ Given, When, Then }) => {
      let busy: Client;
      let silent: Client;

      Given("a logged-in session that is sending data, and another that is silent", async () => {
        clock.set(T);
        busy = await submitWorld().inData();
        silent = await submitWorld().loggedIn();
      });

      When("300 seconds pass on the sessions' clock", async () => {
        clock.set(T + 299_000);
        await busy.frame(HEAD);
        clock.set(T + 300_000);
        await busy.fire();
        await silent.fire();
      });

      Then("the silent session is closed with 421, and the busy one stays open", async () => {
        expect(silent.text().endsWith("421 Idle\r\n")).toBe(true);
        expect(silent.server.closes).toEqual([1000]);
        expect(busy.server.closes).toEqual([]);
        const before = busy.text().length;
        await busy.frame("body\r\n.\r\n");
        expect(busy.text(before)).toBe(OK);
      });
    },
  );
});
