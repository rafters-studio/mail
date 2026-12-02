// The session's tables (RFC 5321 4.1.4, form 01a19de8): every row a whole send does not pass through,
// run in-process over fake ports.
import { describe, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { readMessage } from "../../src/read/index.ts";
import type { Outcome } from "../../src/send/index.ts";
import { createSubmission, type SubmitSession } from "../../src/submit/index.ts";
import { GOLDENS, HOST, PASSWORD, PLAIN, USER } from "./goldens.ts";
import { answerTo, fakePorts, logIn, say, send, sentText, session } from "./harness.ts";

// The real reader, watched, so the header bound can say it was never called.
vi.mock("../../src/read/index.ts", async (original) => {
  const read = await original<typeof import("../../src/read/index.ts")>();
  return { ...read, readMessage: vi.fn(read.readMessage) };
});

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
  test.each(GOLDENS)("$name: every reply is the golden's, whole and pipelined", async (golden) => {
    const s = session(fakePorts().ports);
    for (const { client, server } of golden.turns)
      expect(await say(s, client), client).toBe(server);
    const pipelined = session(fakePorts().ports);
    expect(await say(pipelined, golden.turns.map((t) => t.client).join(""))).toBe(
      golden.turns.map((t) => t.server).join(""),
    );
  });

  test.each(GOLDENS)(
    "$name: a session resumed after every whole command gives the same replies",
    async (golden) => {
      const { ports } = fakePorts();
      let s: SubmitSession = session(ports);
      for (const { client, server, inside } of golden.turns) {
        expect(await say(s, client), client).toBe(server);
        if (inside !== true)
          s = session(ports, { resume: JSON.parse(JSON.stringify(s.snapshot())) });
      }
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

  test("a resume that is not a snapshot throws", () => {
    expect(() => session(fakePorts().ports, { resume: { v: 2 } })).toThrow(z.ZodError);
  });

  test("a bad line closes, and the rest is not read as a command", async () => {
    const s = session(fakePorts().ports);
    expect(await say(s, "NOOP\nQUIT\r\n")).toBe("500 bad line ending\r\n");
    expect(s.closed()).toBe(true);
  });

  test("a line of 12,287 octets fits an AUTH continuation and no command", async () => {
    const s = session(fakePorts().ports);
    expect(await say(s, "AUTH PLAIN\r\n")).toBe("334 \r\n");
    expect(await say(s, `${"x".repeat(12_286)}\r\n`)).toBe("501 Bad encoding\r\n");
    expect(await say(s, `${"x".repeat(12_286)}\r\n`)).toBe("500 line too long\r\n");
  });

  test("the limits are settings", async () => {
    const s = createSubmission({
      ports: fakePorts().ports,
      hostname: HOST,
      limits: { maxSize: 1000, maxRecipients: 1 },
    });
    expect(await say(s, "EHLO client.example\r\n")).toBe(
      `250-${HOST}\r\n250-SIZE 1000\r\n250 AUTH PLAIN LOGIN\r\n`,
    );
    await logIn(s);
    expect(await say(s, "MAIL FROM:<sean@rafters.studio> SIZE=1001\r\n")).toBe("552 Too large\r\n");
    await say(s, "MAIL FROM:<sean@rafters.studio>\r\n");
    expect(await say(s, "RCPT TO:<mary@example.net>\r\n")).toBe("250 Ok\r\n");
    expect(await say(s, "RCPT TO:<jane@example.net>\r\n")).toBe("452 Too many recipients\r\n");
  });
});

describe("logging in", () => {
  const one = async (...lines: string[]): Promise<string[]> => {
    const s = session(fakePorts().ports);
    const replies: string[] = [];
    for (const line of lines) replies.push(await say(s, `${line}\r\n`));
    return replies;
  };

  test.each([
    ["AUTH PLAIN that is not base64", ["AUTH PLAIN !!!!"], ["501 Bad encoding"]],
    ["AUTH PLAIN with no NUL", [`AUTH PLAIN ${btoa("no nuls")}`], ["501 Bad encoding"]],
    ["AUTH PLAIN with four parts", [`AUTH PLAIN ${btoa("a\0b\0c\0d")}`], ["501 Bad encoding"]],
    ["a star after AUTH PLAIN's prompt", ["AUTH PLAIN", "*"], ["334 ", "501 Bad encoding"]],
    ["a star for a username", ["AUTH LOGIN", "*"], ["334 VXNlcm5hbWU6", "501 Bad encoding"]],
    ["a username that is not base64", ["AUTH LOGIN !!!!"], ["501 Bad encoding"]],
    [
      "a star for a password",
      [`AUTH LOGIN ${USER}`, "*"],
      ["334 UGFzc3dvcmQ6", "501 Bad encoding"],
    ],
    [
      "another authorization identity",
      [`AUTH PLAIN ${btoa("other\0user\0password")}`],
      ["535 Bad credentials"],
    ],
    ["the user as its own identity", [`AUTH PLAIN ${btoa("user\0user\0password")}`], ["235 Ok"]],
    [
      "a wrong password",
      [`AUTH LOGIN ${USER}`, btoa("wrong")],
      ["334 UGFzc3dvcmQ6", "535 Bad credentials"],
    ],
  ])("%s", async (_name, lines, replies) => {
    expect(await one(...lines)).toEqual(replies.map((reply) => `${reply}\r\n`));
  });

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

  test("the password of AUTH LOGIN logs in", async () => {
    expect(await one("AUTH LOGIN", USER, PASSWORD)).toEqual([
      "334 VXNlcm5hbWU6\r\n",
      "334 UGFzc3dvcmQ6\r\n",
      "235 Ok\r\n",
    ]);
  });
});

describe("MAIL and RCPT", () => {
  const mail = async (line: string, fake = fakePorts()): Promise<string> => {
    const s = session(fake.ports);
    await logIn(s);
    return say(s, `${line}\r\n`);
  };
  const own = "MAIL FROM:<sean@rafters.studio>";

  test.each([
    ["MAIL FROM:<sean smith@rafters.studio>", "501 Bad address"],
    ["MAIL FROM:<sean@localhost>", "501 Bad address"],
    [`${own} SIZE=26214001`, "552 Too large"],
    [`${own} SIZE=26214000`, "250 Ok"],
    [`${own} size=100`, "250 Ok"],
    [`${own} SMTPUTF8`, "555 Unknown parameter"],
    [`${own} BODY=8BITMIME`, "555 Unknown parameter"],
    [`${own} SIZE=lots`, "555 Unknown parameter"],
    ["MAIL FROM:<ceo@rafters.studio>", "553 Not your address"],
    [`${own} AUTH=<>`, "250 Ok"],
    [`${own} BODY=7BIT`, "250 Ok"],
    ["mail from:<>", "250 Ok"],
  ])("%s answers %s", async (line, reply) => {
    expect(await mail(line)).toBe(`${reply}\r\n`);
  });

  test("a directory that throws answers 451, and a null path asks it nothing", async () => {
    expect(await mail(own, fakePorts({ mayUse: down }))).toBe("451 Try again\r\n");
    const asked = vi.fn(async () => false);
    expect(await mail("MAIL FROM:<>", fakePorts({ mayUse: asked }))).toBe("250 Ok\r\n");
    expect(asked).not.toHaveBeenCalled();
  });

  test.each([
    ["<mary@localhost>", "501 Bad address"],
    ["<@a.example,@b.example:mary@example.net>", "501 Bad address"],
    ["<mary@[192.0.2.1]>", "501 Bad address"],
    ["<mary@example.net,jane@example.net>", "501 Bad address"],
    ["<mary@two@example.net>", "501 Bad address"],
    ["<mary>", "501 Bad address"],
    ["<>", "501 Bad address"],
    ["<mary@example.net> NOTIFY=NEVER", "555 Unknown parameter"],
  ])("RCPT TO:%s answers %s", async (address, reply) => {
    const s = session(fakePorts().ports);
    await logIn(s);
    await say(s, `${own}\r\n`);
    expect(await say(s, `RCPT TO:${address}\r\n`)).toBe(`${reply}\r\n`);
  });

  test("a repeated recipient is named once, and at the limit is not one more", async () => {
    const s = session(fakePorts().ports, { limits: { maxRecipients: 2 } });
    await logIn(s);
    await say(s, `${own}\r\n`);
    expect(await say(s, "rcpt to:<mary@example.net>\r\n")).toBe("250 Ok\r\n");
    expect(await say(s, "RCPT TO:<jane@example.net>\r\n")).toBe("250 Ok\r\n");
    expect(await say(s, "RCPT TO:<john@example.net>\r\n")).toBe("452 Too many recipients\r\n");
    expect(await say(s, "RCPT TO:<mary@example.net>\r\n")).toBe("250 Ok\r\n");
    expect(s.snapshot().phase).toMatchObject({ to: ["mary@example.net", "jane@example.net"] });
  });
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

  test("the envelope sender is the one From address, whatever MAIL FROM said", async () => {
    const fake = fakePorts();
    const s = session(fake.ports);
    await logIn(s);
    expect(await send(s, MESSAGE, { from: "" })).toBe("250 Ok\r\n");
    expect(fake.submitted[0]?.from).toBe("sean@rafters.studio");
  });

  test("a message past maxSize is read whole and refused, and the next command is in step", async () => {
    const fake = fakePorts();
    const s = session(fake.ports, { limits: { maxSize: 10 } });
    await logIn(s);
    await say(s, ENVELOPE);
    expect(await say(s, `${MESSAGE}.\r\nNOOP\r\n`)).toBe("552 Too large\r\n250 Ok\r\n");
    expect(fake.submitted).toEqual([]);
  });

  test("a message that the written fields push past maxSize is refused", async () => {
    const head = `${FROM}Message-ID: <kept@rafters.studio>\r\n\r\n`;
    const fake = fakePorts();
    const s = session(fake.ports, { limits: { maxSize: head.length + 20 } });
    await logIn(s);
    expect(await send(s, `${head}${"x".repeat(18)}\r\n`)).toBe("552 Too large\r\n");
    expect(fake.submitted).toEqual([]);
  });

  test("a header section past 1 MiB is refused unread, and one of exactly 1 MiB is not", async () => {
    const MIB = 1 << 20;
    const head = `${FROM}${DATED}`;
    const room = MIB - head.length;
    const count = Math.floor(room / "X: y\r\n".length);
    // The last field takes up what whole fields leave, so the header is exactly 1 MiB.
    const last = `X: ${"y".repeat(1 + room - count * "X: y\r\n".length)}\r\n`;
    const atLimit = `${head}${"X: y\r\n".repeat(count - 1)}${last}`;
    expect(atLimit.length).toBe(MIB);

    vi.mocked(readMessage).mockClear();
    const past = fakePorts();
    expect(await answerTo(past, `${atLimit}Z: a\r\n\r\nBody\r\n`)).toBe("552 Too large\r\n");
    expect(readMessage).not.toHaveBeenCalled();
    expect(past.submitted).toEqual([]);
    expect(await answerTo(fakePorts(), `${atLimit}\r\nBody\r\n`)).toBe("250 Ok\r\n");
    expect(readMessage).toHaveBeenCalledTimes(1);
  });

  test("the hold key is a Message-ID, and the blob key the digest of what is sent", async () => {
    const fake = fakePorts();
    await answerTo(fake, MESSAGE);
    const [input] = fake.submitted;
    expect(input?.holdKey).toMatch(/^[0-9a-f]{64}@hold\.invalid$/);
    expect(input?.blobKey).toMatch(/^sha256\/[0-9a-f]{64}$/);
    expect(input?.messageId).toBe("kept@rafters.studio");
    expect(sentText(input)).toBe(MESSAGE);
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

  test("provider text cannot break a reply", async () => {
    const final = { ...KINDS.final("mary@example.net"), text: "bad\r\n250 Ok" };
    const fake = fakePorts({ submit: async () => [final] });
    const s = session(fake.ports);
    await logIn(s);
    await say(s, ENVELOPE);
    expect(await say(s, `${MESSAGE}.\r\nNOOP\r\n`)).toBe("554 bad\r\n250 Ok\r\n");
  });

  test.each([
    ["a TypeError", new TypeError("send: bare LF"), "554 Bad message"],
    ["a ZodError", z.string().safeParse(1).error, "554 Bad message"],
    ["any other error", new Error("D1 is down"), "451 Try again"],
    ["a throw that is no error", "not even an error", "451 Try again"],
  ])("%s from submit answers %s", async (_name, error, reply) => {
    const fake = fakePorts({
      submit: async () => {
        throw error;
      },
    });
    expect(await answerTo(fake, MESSAGE)).toBe(`${reply}\r\n`);
  });
});

describe("the notice", () => {
  const failing = [
    KINDS.accepted("mary@example.net"),
    KINDS.final("jane@example.net"),
    KINDS.unknown("john@example.net"),
  ];

  test("it is written before the 250, to the sender's mailbox, naming only the failed recipients", async () => {
    const events: string[] = [];
    const notices: { mailbox: string; bytes: Uint8Array; to: string }[] = [];
    const fake = fakePorts({
      submit: async () => failing,
      notify: async (mailbox, bytes, to) => {
        events.push("notify");
        notices.push({ mailbox, bytes, to });
      },
    });
    const s = session(fake.ports);
    await logIn(s);
    events.push(await send(s, MESSAGE, { to: failing.map((o) => o.recipient) }));
    expect(events).toEqual(["notify", "250 Ok\r\n"]);
    const [notice] = notices;
    expect(notice).toMatchObject({ mailbox: "box", to: "sean@rafters.studio" });
    const text = new TextDecoder().decode(notice?.bytes);
    expect(text).toContain("jane@example.net: refused jane@example.net");
    expect(text).toContain("john@example.net: may not have gone: lost");
    expect(text).not.toContain("mary@example.net");
  });

  test("a row still sending will be asked about again, so no notice reports it", async () => {
    const still: Outcome = { ...KINDS.notFinal("jane@example.net"), text: "still sending" };
    const { reply, notices } = await outcomeOf([KINDS.accepted("mary@example.net"), still]);
    expect(reply).toBe("250 Ok\r\n");
    expect(notices).toEqual([]);
  });

  test("its subject is the message's, decoded and folded flat", async () => {
    const fake = fakePorts({ submit: async () => failing });
    const s = session(fake.ports);
    await logIn(s);
    await send(s, `${FROM}Subject: one\r\n\ttwo\r\n${DATED}\r\nBody\r\n`);
    expect(readMessage(fake.notices[0]?.bytes ?? new Uint8Array()).subject).toBe(
      "Not delivered: one two",
    );
  });

  test("its key holds the failed recipients in order, so a retry's notice is the same message", async () => {
    const idOf = async (kinds: Kind[]): Promise<string | null> => {
      const { notices } = await outcomeOf(
        kinds.map((kind, i) => KINDS[kind](["jane@example.net", "john@example.net"][i] ?? "")),
      );
      return readMessage(notices[0]?.bytes ?? new Uint8Array()).messageId;
    };
    const both = await idOf(["unknown", "unknown"]);
    expect(await idOf(["unknown", "unknown"])).toBe(both);
    expect(await idOf(["unknown", "accepted"])).not.toBe(both);
  });

  test("a notice that cannot be written or delivered is logged, and the reply is still 250", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const quoted = fakePorts({ submit: async () => failing, mayUse: async () => true });
    expect(await answerTo(quoted, `From: "sean"@rafters.studio\r\n${DATED}\r\nBody\r\n`)).toBe(
      "250 Ok\r\n",
    );
    expect(quoted.notices).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);

    const { reply } = await outcomeOf(failing, async () => {
      throw new Error("the mailbox is down");
    });
    expect(reply).toBe("250 Ok\r\n");
    expect(error).toHaveBeenCalledTimes(2);
    expect(String(error.mock.lastCall?.[0])).toContain("the mailbox is down");
    error.mockRestore();
  });

  test("the platform's own clock and entropy write a notice as well as a test's do", async () => {
    const fake = fakePorts({ submit: async () => failing });
    const s = createSubmission({ ports: fake.ports, hostname: HOST });
    await logIn(s);
    expect(await send(s, MESSAGE)).toBe("250 Ok\r\n");
    expect(fake.notices).toHaveLength(1);
  });
});
