import { describe, expect, test } from "vite-plus/test";
import { bindingTransport } from "../src/index.ts";

const RAW = "Subject: hi\r\n\r\nbody\r\n";
const BYTES = new TextEncoder().encode(RAW);
const MESSAGE = { bytes: BYTES, envelope: { from: "me@example.com", to: ["a@x.example"] } };
const make = (from: string, to: string, raw: string) => ({ from, to, raw });
const fail = (code: unknown, message = "said no") => ({ code, message });

/** The one outcome of a binding that throws this value. */
async function thrown(value: unknown) {
  const transport = bindingTransport(
    {
      send: () => {
        throw value;
      },
    },
    make,
  );
  const [outcome] = await transport.send(MESSAGE);
  return outcome;
}

describe("bindingTransport", () => {
  test("one send per recipient, in order, and a throw for one stops no other", async () => {
    const seen: unknown[] = [];
    const transport = bindingTransport(
      {
        send: async (message) => {
          seen.push(message);
          if (seen.length === 1) throw fail("E_RECIPIENT_SUPPRESSED");
        },
      },
      make,
    );
    const outcomes = await transport.send({
      bytes: BYTES,
      envelope: { from: "me@example.com", to: ["a@x.example", "b@x.example"] },
    });
    expect(transport.name).toBe("cloudflare");
    expect(seen).toEqual([
      { from: "me@example.com", to: "a@x.example", raw: RAW },
      { from: "me@example.com", to: "b@x.example", raw: RAW },
    ]);
    expect(outcomes.map(({ recipient, kind }) => [recipient, kind])).toEqual([
      ["a@x.example", "refused"],
      ["b@x.example", "accepted"],
    ]);
  });

  test.each([
    "E_RECIPIENT_SUPPRESSED",
    "E_VALIDATION_ERROR",
    "E_FIELD_MISSING",
    "E_TOO_MANY_RECIPIENTS",
    "E_TOO_MANY_ATTACHMENTS",
    "E_CONTENT_TOO_LARGE",
    "E_HEADER_NOT_ALLOWED",
  ])("%s, about this recipient or message, is a final refusal", async (code) => {
    expect(await thrown(fail(code))).toEqual({
      recipient: "a@x.example",
      kind: "refused",
      final: true,
      stage: "provider",
      code: null,
      text: `${code}: said no`,
    });
  });

  test.each([
    "E_RECIPIENT_NOT_ALLOWED",
    "E_RATE_LIMIT_EXCEEDED",
    "E_DAILY_LIMIT_EXCEEDED",
    "E_SENDER_NOT_VERIFIED",
    "E_SENDER_DOMAIN_NOT_AVAILABLE",
    "E_ACCOUNT_SUSPENDED",
  ])("%s, about the account or the binding, is a refusal not final", async (code) => {
    expect(await thrown(fail(code))).toMatchObject({ kind: "refused", final: false });
  });

  test.each([
    [fail("E_DELIVERY_FAILED"), "E_DELIVERY_FAILED: said no"],
    [fail("E_INTERNAL_SERVER_ERROR"), "E_INTERNAL_SERVER_ERROR: said no"],
    [fail("E_NEW"), "E_NEW: said no"],
    [fail("constructor"), "constructor: said no"],
    [fail(500), "no code: said no"],
    [new Error("said no"), "no code: said no"],
    ["just text", "no code: just text"],
  ])("anything else thrown is unknown: %j", async (value, detail) => {
    expect(await thrown(value)).toEqual({ recipient: "a@x.example", kind: "unknown", detail });
  });

  test.each([
    [{ messageId: "m1" }, "m1"],
    [{ messageId: "" }, null],
    [{ messageId: 7 }, null],
    [undefined, null],
  ])("the result %j gives the provider id %j", async (result, providerId) => {
    const transport = bindingTransport({ send: async () => result }, make);
    expect(await transport.send(MESSAGE)).toEqual([
      { recipient: "a@x.example", kind: "accepted", providerId, text: null },
    ]);
  });

  test("a make that throws is a refusal not final, and the binding is not called", async () => {
    let sent = 0;
    const transport = bindingTransport({ send: async () => void sent++ }, () => {
      throw new Error("bad address");
    });
    expect(await transport.send(MESSAGE)).toEqual([
      {
        recipient: "a@x.example",
        kind: "refused",
        final: false,
        stage: "provider",
        code: null,
        text: "bad address",
      },
    ]);
    expect(sent).toBe(0);
  });
});
