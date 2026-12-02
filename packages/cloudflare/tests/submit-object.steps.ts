// What a person sending from a mail app does, through the submission object (form 01a19de8): each
// scenario is a whole send over a connection's frames, on the real send log, directory and mailbox
// objects on node:sqlite, with a binding that records what it is handed.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect, vi } from "vite-plus/test";
import { binary } from "../../core/src/read/index.ts";
import { clock } from "./clock.ts";
import { gate, MAILBOX, UpgradeResponse, USER } from "./imap-world.ts";
import { submitWorld } from "./submit-world.ts";

// Each login derives a key.
vi.setConfig({ testTimeout: 60_000 });

type World = ReturnType<typeof submitWorld>;
type Client = Awaited<ReturnType<World["connect"]>>;

const T = Date.parse("2026-11-02T12:00:00.000Z");
const OK = "250 Ok\r\n";
const HEAD = `From: ${USER}\r\nSubject: Hi\r\nDate: Mon, 2 Mar 2026 17:00:00 +0000\r\n\r\n`;
const MESSAGE = `${HEAD}body\r\n`;
const ENVELOPE = (to: string[]) =>
  `MAIL FROM:<${USER}>\r\n${to.map((address) => `RCPT TO:<${address}>\r\n`).join("")}DATA\r\n`;

/** One whole send on a logged-in connection, and the reply to its message. */
async function send(client: Client, to: string[]): Promise<string> {
  await client.frame(ENVELOPE(to));
  const before = client.text().length;
  await client.frame(`${MESSAGE}.\r\n`);
  return client.text(before);
}

/** A world whose provider answers by the recipient's name: refused for good, no answer, or accepted. */
function named(): World {
  const w = submitWorld();
  w.email.answer = (to) => {
    if (to.startsWith("refused@")) return { code: "E_RECIPIENT_SUPPRESSED", message: "no" };
    if (to.startsWith("lost@")) return new Error("connection lost");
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

  Scenario("A mail app's retry sends nothing twice", ({ Given, When, Then }) => {
    let w: World;
    let earned: string;
    let again: string;

    Given("a person whose message was sent and whose reply was dropped", async () => {
      w = submitWorld();
      const first = await w.loggedIn();
      earned = await send(first, ["a@x.example"]);
      // The app goes without acting on the reply.
      await first.conn.object.webSocketClose(first.server.socket);
      expect(w.handed).toHaveLength(1);
    });

    When("their mail app sends the same bytes again", async () => {
      again = await send(await w.loggedIn(), ["a@x.example"]);
    });

    Then("nothing is sent a second time, and the app gets the answer the first try earned", () => {
      expect(earned).toBe(OK);
      expect(again).toBe(earned);
      expect(w.handed).toHaveLength(1);
    });
  });

  Scenario("The reply says what happened to the recipients", ({ Given, When, Then }) => {
    let w: World;
    let client: Client;
    let reply: string;

    Given("a person logged in to the submission session", async () => {
      w = named();
      client = await w.loggedIn();
    });

    When(
      "they send to recipients of whom one is accepted and one is refused for good",
      async () => {
        reply = await send(client, ["a@x.example", "refused@x.example"]);
      },
    );

    Then(
      "the reply accepts the message, and it is not said to have reached the refused recipient",
      () => {
        expect(reply).toBe(OK);
        expect(w.rows("SELECT recipient, state, final FROM sends ORDER BY recipient")).toEqual([
          { recipient: "a@x.example", state: "accepted", final: null },
          { recipient: "refused@x.example", state: "refused", final: 1 },
        ]);
      },
    );
  });

  Scenario("A failure after the reply reaches the person as mail", ({ Given, When, Then }) => {
    let w: World;
    let client: Client;

    Given("a person logged in to the submission session", async () => {
      w = named();
      client = await w.loggedIn();
    });

    When("they send a message and one recipient is refused", async () => {
      expect(await send(client, ["a@x.example", "refused@x.example"])).toBe(OK);
    });

    Then("a notice naming that recipient arrives in their mailbox", async () => {
      expect(await w.uids(MAILBOX)).toBe(1);
      const [notice] = notices(w);
      expect(notice).toContain("Subject: Not delivered: Hi");
      expect(notice).toContain("refused@x.example");
      expect(notice).not.toContain("a@x.example");
    });
  });

  Scenario("Mail keeps what a person sent", ({ Given, When, Then }) => {
    let w: World;

    Given("a person's mailbox and their mail app", () => {
      w = submitWorld();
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

    Then("the person's Sent holds one copy of what was sent", async () => {
      expect(await w.uids(`${MAILBOX}/Sent`)).toBe(1);
      const [kept] = [...w.blobs.values()];
      expect(binary(kept ?? new Uint8Array())).toContain(MESSAGE);
      expect(w.handed).toHaveLength(1);
    });
  });

  Scenario("A retry is answered from the send log", ({ Given, When, Then }) => {
    const to = ["lost@x.example", "a@x.example", "refused@x.example"];
    let w: World;
    let again: string;

    Given(
      "a message already sent once, its recipients held as accepted, refused for good and unknown",
      async () => {
        clock.set(T);
        w = named();
        expect(await send(await w.loggedIn(), to)).toBe(OK);
        // Past the 900 seconds in which an unknown row may belong to an attempt still running.
        clock.advance(900_000);
      },
    );

    When("the mail app sends the same bytes again", async () => {
      again = await send(await w.loggedIn(), to);
    });

    Then(
      "each recipient is answered from what the send log holds, and none already reached is sent to",
      async () => {
        expect(again).toBe(OK);
        expect(w.handed.map((message) => message.to)).toEqual(to);
        // The retry's notice names the same failures, so it is the same message in the mailbox.
        expect(await w.uids(MAILBOX)).toBe(1);
        for (const notice of notices(w)) {
          expect(notice).toContain("refused@x.example");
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
      await client.frame(`AUTH PLAIN ${btoa(`\0${USER}\0correct horse`)}\r\n`);
      expect(client.text().endsWith("235 Ok\r\n")).toBe(true);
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
