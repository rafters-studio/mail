// The address rules (RFC 5322 3.4, 3.4.1) that no reading fixture shows.
import { expect, test } from "vite-plus/test";
import { readAddresses, sameMailbox } from "../../src/read/index.ts";

const mary = { name: null, local: "mary", domain: "example.net" };

test("mailboxes that differ only in the case of their domain are the same", () => {
  expect(sameMailbox(mary, { ...mary, domain: "EXAMPLE.NET" })).toBe(true);
});

test("mailboxes that differ in the case of their local part are different", () => {
  expect(sameMailbox(mary, { ...mary, local: "Mary" })).toBe(false);
});

test("domains compare ignoring ASCII case only", () => {
  const kelvin = { name: null, local: "a", domain: "Kelvin.test" };
  expect(sameMailbox(kelvin, { ...kelvin, domain: "kelvin.test" })).toBe(false);
});

test("group members are separated by commas", () => {
  expect(readAddresses("G: a@x.test b@x.test;")).toBeNull();
  expect(readAddresses("G: a@x.test, b@x.test;")).toEqual([
    {
      group: "G",
      members: [
        { name: null, local: "a", domain: "x.test" },
        { name: null, local: "b", domain: "x.test" },
      ],
    },
  ]);
});
