// The session's rules (RFC 5321 4.1.4, form 01a19de8) that no scenario shows, run in-process over fake ports.
import { describe, expect, test } from "vite-plus/test";
import type { Outcome } from "../../src/send/index.ts";
import { type SubmitSession } from "../../src/submit/index.ts";
import { GOLDENS, PLAIN } from "./goldens.ts";
import { answerTo, fakePorts, logIn, say, send, sentText, session } from "./harness.ts";

const FROM = "From: sean@rafters.studio\r\n";
const DATED = "Date: Mon, 2 Mar 2026 10:00:00 -0700\r\nMessage-ID: <kept@rafters.studio>\r\n";
const MESSAGE = `${FROM}${DATED}\r\nBody\r\n`;
const ENVELOPE = "MAIL FROM:<sean@rafters.studio>\r\nRCPT TO:<mary@example.net>\r\nDATA\r\n";
const down = async (): Promise<never> => {
  throw new Error("D1 is down");
};

// The outcome table's four kinds.
const KINDS = {
  accepted: (recipient: string): Outcome => ({
    recipient,
    kind: "accepted",
    providerId: null,
    text: null,
  }),
  final: (recipient: string): Outcome => ({
    recipient,
    kind: "refused",
    final: true,
    stage: "data",
    code: 550,
    text: `refused ${recipient}`,
  }),
  notFinal: (recipient: string): Outcome => ({
    recipient,
    kind: "refused",
    final: false,
    stage: "data",
    code: 451,
    text: "later",
  }),
  unknown: (recipient: string): Outcome => ({ recipient, kind: "unknown", detail: "lost" }),
};
type Kind = keyof typeof KINDS;
const ALL_KINDS: Kind[] = ["accepted", "final", "notFinal", "unknown"];

/** A logged-in session's reply to one message whose recipients get these outcomes, and its notices. */
async function outcomeOf(outcomes: Outcome[], notify?: () => Promise<void>) {
  const fake = fakePorts({
    submit: async () => outcomes,
    ...(notify === undefined ? {} : { notify }),
  });
  const s = session(fake.ports);
  await logIn(s);
  const reply = await send(s, MESSAGE, { to: outcomes.map((o) => o.recipient) });
  return { reply, notices: fake.notices, phase: s.snapshot().phase };
}

describe("the command table", () => {
  test.each(GOLDENS)(
    "$name: every reply is the golden's, resumed after every whole command and pipelined",
    async (golden) => {
      const { ports } = fakePorts();
      let s: SubmitSession = session(ports);
      for (const { client, server, inside } of golden.turns) {
        expect(await say(s, client), client).toBe(server);
        if (inside !== true)
          s = session(ports, { resume: JSON.parse(JSON.stringify(s.snapshot())) });
      }
      const pipelined = session(fakePorts().ports);
      expect(await say(pipelined, golden.turns.map((t) => t.client).join(""))).toBe(
        golden.turns.map((t) => t.server).join(""),
      );
    },
  );

  test("a session resumed inside a message reads nothing as a command, and closes", async () => {
    const fake = fakePorts();
    const live = session(fake.ports);
    await logIn(live);
    await say(live, ENVELOPE);
    const s = session(fake.ports, { resume: live.snapshot() });
    expect(await say(s, "RCPT TO:<x>\r\n")).toBe("421 Connection lost\r\n");
    expect(s.closed()).toBe(true);
    expect(await say(s, "NOOP\r\n")).toBe("");
    expect(fake.submitted).toEqual([]);
  });

  test("a bad line closes, and the rest is not read as a command", async () => {
    const s = session(fakePorts().ports);
    expect(await say(s, "NOOP\nQUIT\r\n")).toBe("500 bad line ending\r\n");
    expect(s.closed()).toBe(true);
  });
});

describe("logging in", () => {
  test("a login that throws answers 454, however often, and closes nothing", async () => {
    const s = session(fakePorts({ login: down }).ports);
    for (let i = 0; i < 4; i++) {
      expect(await say(s, `AUTH PLAIN ${PLAIN}\r\n`)).toBe("454 Try again\r\n");
    }
    expect(s.closed()).toBe(false);
  });

  test("only a 535 counts toward the three that close, and the count is saved", async () => {
    const wrong = `AUTH PLAIN ${btoa("\0user\0wrong")}\r\n`;
    let s = session(fakePorts().ports);
    expect(await say(s, wrong)).toBe("535 Bad credentials\r\n");
    expect(await say(s, "AUTH PLAIN !!!!\r\n")).toBe("501 Bad encoding\r\n");
    expect(await say(s, "AUTH GSSAPI\r\n")).toBe("504 Unknown mechanism\r\n");
    expect(await say(s, wrong)).toBe("535 Bad credentials\r\n");
    s = session(fakePorts().ports, { resume: s.snapshot() });
    expect(s.snapshot().failures).toBe(2);
    expect(await say(s, `${wrong}NOOP\r\n`)).toBe(
      "535 Bad credentials\r\n421 Too many failures\r\n",
    );
    expect(s.closed()).toBe(true);
  });
});

test("a recipient past the limit, with a bad address or with a parameter is refused, and never answered 250", async () => {
  const s = session(fakePorts().ports, { limits: { maxRecipients: 1 } });
  await logIn(s);
  await say(s, "MAIL FROM:<sean@rafters.studio>\r\nRCPT TO:<mary@example.net>\r\n");
  expect(await say(s, "RCPT TO:<jane@example.net>\r\n")).toBe("452 Too many recipients\r\n");
  expect(await say(s, "RCPT TO:<jane@localhost>\r\n")).toBe("501 Bad address\r\n");
  expect(await say(s, "RCPT TO:<mary@example.net> NOTIFY=NEVER\r\n")).toBe(
    "555 Unknown parameter\r\n",
  );
});

describe("the message", () => {
  test.each([
    ["no From", `${DATED}\r\nBody\r\n`, "553 Not your address"],
    [
      "a From with no dot in its domain",
      `From: sean@localhost\r\n${DATED}\r\nBody\r\n`,
      "553 Not your address",
    ],
    [
      "a Sender that is someone else's",
      `${FROM}Sender: ceo@rafters.studio\r\n${DATED}\r\nBody\r\n`,
      "553 Not your address",
    ],
  ])("%s is refused, and nothing is handed on", async (_name, message, reply) => {
    const fake = fakePorts();
    expect(await answerTo(fake, message)).toBe(`${reply}\r\n`);
    expect(fake.submitted).toEqual([]);
  });

  test("a directory that throws when the message ends answers 451", async () => {
    const fake = fakePorts();
    const s = session(fake.ports);
    await logIn(s);
    await say(s, "MAIL FROM:<>\r\nRCPT TO:<mary@example.net>\r\nDATA\r\n");
    fake.ports.mayUse = down;
    expect(await say(s, `${MESSAGE}.\r\n`)).toBe("451 Try again\r\n");
  });

  test("a message past maxSize is read whole and refused, and the next command is in step", async () => {
    const fake = fakePorts();
    const s = session(fake.ports, { limits: { maxSize: 10 } });
    await logIn(s);
    await say(s, ENVELOPE);
    expect(await say(s, `${MESSAGE}.\r\nNOOP\r\n`)).toBe("552 Too large\r\n250 Ok\r\n");
    expect(fake.submitted).toEqual([]);
  });

  test("the hold key is the host's hash, and so is the left side of a Message-ID it writes", async () => {
    const asked: string[] = [];
    const fake = fakePorts({
      holdHash: async (mailbox) => {
        asked.push(mailbox);
        return "host-hash";
      },
    });
    await answerTo(fake, `${FROM}Date: Mon, 2 Mar 2026 10:00:00 -0700\r\n\r\nBody\r\n`);
    await answerTo(fake, MESSAGE);
    const [written, kept] = fake.submitted;
    expect(asked).toEqual(["box", "box"]);
    expect(written?.holdKey).toBe("host-hash@hold.invalid");
    expect(written?.messageId).toBe("host-hash@rafters.studio");
    expect(kept?.messageId).toBe("kept@rafters.studio");
    expect(sentText(kept)).toBe(MESSAGE);
  });

  test("identical bytes with no Date are held the same day and new on a later one", async () => {
    const holdKey = async (message: string, at: string): Promise<string | undefined> => {
      const fake = fakePorts();
      const s = session(fake.ports, { now: () => new Date(at) });
      await logIn(s);
      await send(s, message);
      return fake.submitted[0]?.holdKey;
    };
    const noDate = `${FROM}Message-ID: <kept@rafters.studio>\r\n\r\nBody\r\n`;
    const today = await holdKey(noDate, "2026-03-02T01:00:00Z");
    expect(await holdKey(noDate, "2026-03-02T23:00:00Z")).toBe(today);
    expect(await holdKey(noDate, "2026-03-03T01:00:00Z")).not.toBe(today);
    expect(await holdKey(noDate.replace("Body", "Edit"), "2026-03-02T01:00:00Z")).not.toBe(today);
    expect(await holdKey(MESSAGE, "2026-03-02T01:00:00Z")).toBe(
      await holdKey(MESSAGE, "2026-03-03T01:00:00Z"),
    );
  });
});

describe("the answer", () => {
  /** The form's outcome table, written out: what a set of kinds answers, first refusal named. */
  const tableReply = (kinds: Kind[]): string => {
    if (kinds.includes("accepted")) return "250 Ok\r\n";
    if (kinds.includes("notFinal")) return "451 Try again\r\n";
    if (kinds.includes("unknown")) return "250 Ok\r\n";
    return "554 refused r0@example.net\r\n";
  };
  const lists = ALL_KINDS.flatMap((a) => [
    [a],
    ...ALL_KINDS.flatMap((b) => [[a, b], ...ALL_KINDS.map((c) => [a, b, c])]),
  ]);

  test("every combination over one to three recipients answers by the outcome table, with a notice only after a 250 that has a failure", async () => {
    expect(lists).toHaveLength(4 + 16 + 64);
    for (const kinds of lists) {
      const outcomes = kinds.map((kind, i) => KINDS[kind](`r${i}@example.net`));
      const { reply, notices, phase } = await outcomeOf(outcomes);
      expect(reply, kinds.join()).toBe(tableReply(kinds));
      expect(phase, kinds.join()).toEqual({ name: "ready", mailbox: "box" });
      const failed = kinds.some((k) => k !== "accepted");
      expect(notices.length, kinds.join()).toBe(failed && reply.startsWith("250") ? 1 : 0);
    }
  });

  test("an outage while sending answers 451, and never 250", async () => {
    for (const port of ["holdHash", "submit"])
      expect(await answerTo(fakePorts({ [port]: down }), MESSAGE), port).toBe("451 Try again\r\n");
  });
});
