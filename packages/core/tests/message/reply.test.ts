// A reply's threading, subject and copies (RFC 5322 3.6.3 to 3.6.5), beyond what the scenarios show.
import { expect, test } from "vite-plus/test";
import type { Mail } from "../../src/message/index.ts";
import { header, testMail } from "../cases.ts";
import { john, mary } from "../fixtures/people.ts";

const doc = [{ p: ["Hello."] }];
const box = (local: string, domain: string) => ({ addr: { local, domain } });

/** Mary's reply to a parent, to all or not. */
function reply(parent: Parameters<Mail["replyTo"]>[0], all = false) {
  return testMail().replyTo(parent)({ from: mary, all, doc });
}

test("a parent with one In-Reply-To and no References gives that id, then its Message-ID", () => {
  const written = reply({ from: [john], messageId: "c@x.test", inReplyTo: ["b@x.test"], doc });
  expect(header(written, "References")).toBe("<b@x.test> <c@x.test>");
});

test("a parent with no ids gives a reply with neither field", () => {
  const written = reply({ from: [john], doc });
  expect(header(written, "In-Reply-To")).toBeUndefined();
  expect(header(written, "References")).toBeUndefined();
});

test.each([
  ['"RE:" in any case becomes one "Re: "', "RE: Saying Hello", "Re: Saying Hello"],
  ['several "Re:" become one', "Re: re: Saying Hello", "Re: Saying Hello"],
  ['no subject gives "Re:"', undefined, "Re:"],
])("%s", (_rule, subject, written) => {
  expect(header(reply({ from: [john], subject, doc }), "Subject")).toBe(written);
});

test("reply-all does not copy the person the reply is to", () => {
  const written = reply(
    { from: [john], to: [mary], cc: [john, box("ann", "example.org")], doc },
    true,
  );
  expect(header(written, "Cc")).toBe("ann@example.org");
});

test("reply-all expands a group into its members", () => {
  const team = { group: "Team", members: [box("ann", "example.org"), box("bob", "example.org")] };
  expect(header(reply({ from: [john], to: [team], doc }, true), "Cc")).toBe(
    "ann@example.org, bob@example.org",
  );
});

test("reply-all to an empty group copies no one", () => {
  // A group may hold no mailbox (RFC 5322 3.4), so there is no one to copy.
  const nobody = { group: "Undisclosed recipients", members: [] };
  expect(header(reply({ from: [john], to: [nobody], doc }, true), "Cc")).toBeUndefined();
});

test("a parent with no date is quoted without one", () => {
  expect(new TextDecoder().decode(reply({ from: [john], doc }).bytes)).toContain(
    "\r\nJohn Doe <jdoe@machine.example> wrote:\r\n> Hello.\r\n",
  );
});
