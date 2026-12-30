import { describe, expect, test } from "vite-plus/test";
import {
  createSender,
  outcomeSchema,
  smtpTransport,
  type Outgoing,
  type Transport,
} from "../../src/send/index.ts";
import {
  FROM,
  memorySends,
  MESSAGE,
  octets,
  outgoing,
  SETTINGS,
  writtenOf,
  type Row,
} from "./script.ts";

const A = "a@example.net";
const B = "b@example.org";

/** A transport answering accepted, recording what it was given. */
function acceptingTransport() {
  const seen: Outgoing[] = [];
  const transport: Transport = {
    name: "fake",
    send: async (message) => {
      seen.push(message);
      return message.envelope.to.map((recipient) => ({
        recipient,
        kind: "accepted",
        providerId: null,
        text: null,
      }));
    },
  };
  return { transport, seen };
}

describe("createSender", () => {
  test("every recipient is claimed as unknown, at one time, before the transport runs, and a throw from any port reaches the caller", async () => {
    const sends = memorySends();
    const claimedAt: Date[] = [];
    const claim = sends.claim;
    sends.claim = (c) => {
      claimedAt.push(c.at);
      return claim(c);
    };
    const seen: (Row | undefined)[] = [];
    const transport: Transport = {
      name: "fake",
      send: async ({ envelope }) => {
        seen.push(...envelope.to.map((recipient) => sends.rows.get(recipient)));
        throw new Error("the connection died");
      },
    };
    const at = new Date("2026-03-02T17:00:00Z");
    const send = createSender({ transport, sends, now: () => at });
    await expect(send(writtenOf(octets(MESSAGE), FROM, [A, B]))).rejects.toThrow("connection died");
    expect(seen).toEqual([{ state: "unknown" }, { state: "unknown" }]);
    expect(claimedAt).toEqual([at, at]);
    expect([...sends.rows.values()]).toEqual([{ state: "unknown" }, { state: "unknown" }]);
    sends.claim = () => Promise.reject(new Error("D1 is down"));
    await expect(send(writtenOf(octets(MESSAGE), FROM, [A]))).rejects.toThrow("D1 is down");
    expect(seen).toHaveLength(2);
    const unsettled = { ...memorySends(), settle: () => Promise.reject(new Error("D1 is full")) };
    const accepting = createSender({ transport: acceptingTransport().transport, sends: unsettled });
    await expect(accepting(writtenOf(octets(MESSAGE), FROM, [A]))).rejects.toThrow("D1 is full");
  });

  test.each([
    ["a byte of 0x80", writtenOf(Uint8Array.of(0x41, 0x80, 0x0d, 0x0a), FROM, [A])],
    ["a bare CR", writtenOf(octets("a\rb\r\n"), FROM, [A])],
    ["a bare LF", writtenOf(octets("a\nb\r\n"), FROM, [A])],
    ["no final CRLF", writtenOf(octets("a\r\nb"), FROM, [A])],
    ["a control character in from", writtenOf(octets(MESSAGE), "a\u0001@example.net", [A])],
    ["a space in to", writtenOf(octets(MESSAGE), FROM, [A, "a b@example.net"])],
    ["a less-than in to", writtenOf(octets(MESSAGE), FROM, ["<a@example.net"])],
    ["a greater-than in to", writtenOf(octets(MESSAGE), FROM, ["a@example.net>"])],
  ])("%s throws a TypeError, and claims nothing", async (_what, written) => {
    const sends = memorySends();
    const { transport, seen } = acceptingTransport();
    await expect(createSender({ transport, sends })(written)).rejects.toThrow(TypeError);
    expect(sends.claims).toBe(0);
    expect(seen).toEqual([]);
  });
});

describe("smtpTransport", () => {
  test.each([
    [new Error("no route"), "no route"],
    ["refused by string", "refused by string"],
  ])("an open that throws %s refuses every recipient, not final", async (thrown, text) => {
    const transport = smtpTransport({
      name: "fake",
      open: async () => {
        throw thrown;
      },
      ...SETTINGS,
    });
    const outcomes = await transport.send(outgoing([A, B]));
    expect(outcomes).toEqual(
      [A, B].map((recipient) => ({
        recipient,
        kind: "refused",
        final: false,
        stage: "connect",
        code: null,
        text,
      })),
    );
    expect(outcomes.map((outcome) => outcomeSchema.parse(outcome))).toEqual(outcomes);
  });
});
