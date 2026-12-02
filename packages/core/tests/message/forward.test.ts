// A forward's subject, header block and attached original (form 01a18fda; RFC 2046 5.2.1),
// beyond what the scenario shows.
import { expect, test } from "vite-plus/test";
import type { Mail } from "../../src/message/index.ts";
import { expectRefused, header, testMail, text } from "../cases.ts";
import { parent } from "../fixtures/parents.ts";
import { jane, john, mary } from "../fixtures/people.ts";

const doc = [{ p: ["Hello."] }];
const box = (local: string, domain: string) => ({ addr: { local, domain } });

/** Mary's forward of a parent to jane. */
function forward(original: Parameters<Mail["forward"]>[0]) {
  return testMail().forward(original)({ from: mary, to: [jane], doc: [{ p: ["See below."] }] });
}

test.each([
  ['"FW:" becomes one "Fwd: "', "FW: Saying Hello", "Fwd: Saying Hello"],
  ['no subject gives "Fwd:"', undefined, "Fwd:"],
])("%s", (_rule, subject, written) => {
  expect(header(forward({ from: [john], subject, doc }), "Subject")).toBe(written);
});

test("an original with a Cc shows its Cc line", () => {
  expect(text(forward(parent("a1.2"))).split("\r\n")).toContain(
    'Cc: boss@nil.test, Giant; "Big" Box <sysservices@example.net>',
  );
});

test("an original addressed to a group shows the group", () => {
  const team = { group: "Team", members: [box("ann", "example.org"), box("bob", "example.org")] };
  expect(text(forward({ from: [john], to: [team], doc })).split("\r\n")).toContain(
    "To: Team: ann@example.org, bob@example.org;",
  );
});

test("an original that is not 7bit is refused as an attachment", () => {
  const raw = new Uint8Array([
    ...Buffer.from("From: jdoe@machine.example\r\n\r\nCaf"),
    0xe9,
    13,
    10,
  ]);
  expectRefused(
    (mail) =>
      mail.forward({ from: [john], doc, raw })({ from: mary, to: [jane], doc, attach: true }),
    "not-7bit",
    "raw",
    "the original is not 7bit; forward it inline",
  );
});
