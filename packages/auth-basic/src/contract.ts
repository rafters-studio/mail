// One contract any login answers (research 01a1a4c4): "15 of 15 on basic, RESP and local Cloudflare KV, plain and wrapped, in workerd". Its work rule is research 01a1adec's: an unknown user and a wrong password do the same work, by the strategy's own counter.
import { binaryText, hex, type Login } from "./login.ts";

/** One user a strategy stores: its username, its mailbox and the password, as binary text, that opens it. */
export type Seed = { user: string; mailbox: string; password: string };
/** A strategy under test, built from seeds; `raw` holds users whose stored row is not valid, with basic's form of that row as `value`. */
export type Make = (seeds: Seed[], raw: { user: string; value: unknown }[]) => Promise<Login>;
/** Runs `work` and gives what the strategy did while it ran, in the strategy's own unit. */
export type Counter = <T>(work: () => Promise<T>) => Promise<{ value: T; work: number }>;
export type ClauseResult = { name: string; ok: boolean; work: number; detail?: string };

const randomHex = (n: number): string => hex(crypto.getRandomValues(new Uint8Array(n)).buffer);

/** Basic's counter: each PBKDF2 derivation `work` starts, counted by wrapping deriveBits only while it runs. */
export async function countHashes<T>(work: () => Promise<T>): Promise<{ value: T; work: number }> {
  const { subtle } = crypto;
  const original = subtle.deriveBits;
  let hashes = 0;
  subtle.deriveBits = function (this: typeof subtle, ...args: Parameters<typeof original>) {
    hashes += 1;
    return original.apply(this, args);
  };
  try {
    return { value: await work(), work: hashes };
  } finally {
    subtle.deriveBits = original;
  }
}

/** Research 01a1adec: every clause gives its value; an unknown user does what a wrong password does, which the counter must see. */
export async function runContract(make: Make, count: Counter): Promise<ClauseResult[]> {
  const run = randomHex(4);
  const u = (s: string): string => `${run}-${s}`;
  const alice = randomHex(32);
  const bob = randomHex(32);
  const dee = randomHex(32);
  const nonAscii = `pässwörd-☃-${run}`;
  const login = await make(
    [
      { user: u("alice"), mailbox: "box-a", password: alice },
      { user: u("bob"), mailbox: "box-a", password: bob },
      { user: u("carol"), mailbox: "box-c", password: binaryText(nonAscii) },
      { user: u("désirée"), mailbox: "box-d", password: dee },
    ],
    [
      {
        user: u("mangled"),
        value: {
          user: u("mangled"),
          mailbox: "box-x",
          salt: "zz",
          iterations: 100_000,
          hash: "00",
        },
      },
      {
        user: u("toomany"),
        value: {
          user: u("toomany"),
          mailbox: "box-x",
          salt: "00".repeat(16),
          iterations: 100_001,
          hash: "00".repeat(32),
        },
      },
    ],
  );
  const results: ClauseResult[] = [];
  const is = async (
    name: string,
    user: string,
    password: string,
    want: string | null,
    rule: (work: number) => string | null = () => null,
  ): Promise<number> => {
    try {
      const { value, work } = await count(() => login(user, password, "198.51.100.7"));
      const failed = value === want ? rule(work) : `got ${value}`;
      results.push(
        failed === null
          ? { name, ok: true, work }
          : { name, ok: false, work, detail: `${failed}, work ${work}` },
      );
      return work;
    } catch (error) {
      results.push({ name, ok: false, work: -1, detail: `threw ${String(error)}` });
      return -1;
    }
  };
  // The clauses, in this order, each with this name and these arguments.
  await is("correct password gives the mailbox", u("alice"), alice, "box-a");
  await is("second user on one mailbox gives that mailbox", u("bob"), bob, "box-a");
  const wrong = await is(
    "wrong password is null, and the counter sees its work",
    u("alice"),
    bob,
    null,
    (w) => (w > 0 ? null : "the counter saw no work"),
  );
  await is(
    "unknown user is null and does the work of a wrong password",
    u("nobody"),
    alice,
    null,
    (w) => (w === wrong ? null : `a wrong password did ${wrong}`),
  );
  await is("prefix of the password is null", u("alice"), alice.slice(0, -1), null);
  await is("empty password is null", u("alice"), "", null);
  await is("empty user is null", "", alice, null);
  await is(
    "octets as the session hands them: non-ASCII password",
    u("carol"),
    binaryText(nonAscii),
    "box-c",
  );
  await is("non-ASCII user", binaryText(u("désirée")), dee, "box-d");
  await is("malformed entry is null", u("mangled"), alice, null);
  await is("iterations above 100000 is refused as malformed", u("toomany"), alice, null);
  await is(
    "a user holding CRLF and a command is only a key",
    `${u("alice")}\r\nFLUSHALL\r\n`,
    alice,
    null,
  );
  await is("a user with a space is only a key", `${u("alice")} x`, alice, null);
  await is("users are compared exactly", u("ALICE"), alice, null);
  await is("others still work after all that", u("alice"), alice, "box-a");
  return results;
}
