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
});
