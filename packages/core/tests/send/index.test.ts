import { describe, expect, test } from "vite-plus/test";
import {
  createSender,
  outcomeSchema,
  smtpTransport,
  type Outgoing,
  type Transport,
} from "../../src/send/index.ts";
import { CASE_NAMES, writeCase } from "../cases.ts";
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
const C = "c@example.com";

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
  test("every recipient is claimed as unknown, at one time, before the transport runs", async () => {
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
        return [];
      },
    };
    const at = new Date("2026-03-02T17:00:00Z");
    await createSender({ transport, sends, now: () => at })(
      writtenOf(octets(MESSAGE), FROM, [A, B]),
    );
    expect(seen).toEqual([{ state: "unknown" }, { state: "unknown" }]);
    expect(claimedAt).toEqual([at, at]);
  });

  test("outcomes are settled in the order the transport gave them", async () => {
    const sends = memorySends();
    const settled: string[] = [];
    const settle = sends.settle;
    sends.settle = (messageId, outcome, at) => {
      settled.push(outcome.recipient);
      return settle(messageId, outcome, at);
    };
    const { transport } = acceptingTransport();
    await createSender({ transport, sends })(writtenOf(octets(MESSAGE), FROM, [B, A, C]));
    expect(settled).toEqual([B, A, C]);
  });

  test("a transport that throws makes send throw, and leaves every row unknown", async () => {
    const sends = memorySends();
    const transport: Transport = {
      name: "fake",
      send: async () => {
        throw new Error("transport failed");
      },
    };
    const send = createSender({ transport, sends });
    await expect(send(writtenOf(octets(MESSAGE), FROM, [A, B]))).rejects.toThrow(
      "transport failed",
    );
    expect([...sends.rows.values()]).toEqual([{ state: "unknown" }, { state: "unknown" }]);
  });

  test("with every recipient already answered, the transport is not called", async () => {
    const sends = memorySends(
      new Map<string, Row>([
        [C, { state: "refused", final: true }],
        [A, { state: "accepted" }],
        [B, { state: "unknown" }],
      ]),
    );
    const { transport, seen } = acceptingTransport();
    const sent = await createSender({ transport, sends })(
      writtenOf(octets(MESSAGE), FROM, [A, B, C]),
    );
    expect(seen).toEqual([]);
    expect(sent).toMatchObject({ provider: "fake", outcomes: [], held: [A, B, C] });
  });

  test.each([
    ["a byte of 0x80", writtenOf(Uint8Array.of(0x41, 0x80, 0x0d, 0x0a), FROM, [A])],
    ["a bare CR", writtenOf(octets("a\rb\r\n"), FROM, [A])],
    ["a bare LF", writtenOf(octets("a\nb\r\n"), FROM, [A])],
    ["no final CRLF", writtenOf(octets("a\r\nb"), FROM, [A])],
    ["a control character in from", writtenOf(octets(MESSAGE), "a\u0001@example.net", [A])],
    ["a space in to", writtenOf(octets(MESSAGE), FROM, ["a b@example.net"])],
    ["a less-than in to", writtenOf(octets(MESSAGE), FROM, ["<a@example.net"])],
    ["a greater-than in to", writtenOf(octets(MESSAGE), FROM, ["a@example.net>"])],
  ])("%s throws a TypeError, and claims nothing", async (_what, written) => {
    const sends = memorySends();
    const { transport, seen } = acceptingTransport();
    await expect(createSender({ transport, sends })(written)).rejects.toThrow(TypeError);
    expect(sends.claims).toBe(0);
    expect(seen).toEqual([]);
  });

  test.each(CASE_NAMES)("the writer's %s passes the checks", async (name) => {
    const written = writeCase(name);
    const { transport } = acceptingTransport();
    const sent = await createSender({ transport, sends: memorySends() })(written);
    expect(sent.outcomes).toHaveLength(written.envelope.to.length);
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
