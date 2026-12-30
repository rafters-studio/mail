// readDate's rules (RFC 5322 3.3, 4.3) that no reading fixture shows.
import { expect, test } from "vite-plus/test";
import { readDate } from "../../src/read/index.ts";

test.each([
  [
    "a weekday that does not match",
    "Fri, 2 Mar 2026 10:00:00 +0000",
    "day of the week does not match",
  ],
  ["zone minutes over 59", "Mon, 2 Mar 2026 10:00:00 +0060", "zone minutes over 59"],
  ["an hour of 24", "2 Mar 2026 24:00 +0000", "not a time of day"],
  ["a signed zone that is not four digits", "2 Mar 2026 10:00 +05", "not a date"],
  ["a time with seconds and no zone", "Mon, 2 Mar 2026 10:00:05", "not a date"],
])("%s has no instant", (_rule, text, problem) => {
  expect(readDate(text)).toEqual({ instant: null, problem });
});

test.each([
  [
    "-0000 is an unknown zone, not Universal Time",
    "Mon, 2 Mar 2026 10:00:00 -0000",
    "2026-03-02T10:00:00Z",
    null,
  ],
  ["a military zone is unknown", "Mon, 2 Mar 2026 10:00:00 Z", "2026-03-02T10:00:00Z", null],
  [
    "a two-digit year under 50 is in the 2000s, and a US zone is applied",
    "2 Mar 26 10:00 EST",
    "2026-03-02T15:00:00Z",
    "EST",
  ],
  ["a three-digit year adds 1900", "2 Mar 126 10:00 +0000", "2026-03-02T10:00:00Z", "+0000"],
  [
    "a leap second is the first second of the next minute",
    "Sat, 31 Dec 2016 23:59:60 +0000",
    "2017-01-01T00:00:00Z",
    "+0000",
  ],
  ["a named zone is kept as written", "2 Mar 2026 10:00 Gmt", "2026-03-02T10:00:00Z", "Gmt"],
])("%s", (_rule, text, instant, zone) => {
  expect(readDate(text)).toEqual({ instant: new Date(instant), zone });
});

test("a four-digit year under 100 is that year", () => {
  expect(readDate("1 Jan 0049 00:00 +0000").instant?.getUTCFullYear()).toBe(49);
});
