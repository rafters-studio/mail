// One contract any login answers (research 01a1a4c4): "15 of 15 on basic, RESP and local Cloudflare KV, plain and wrapped, in workerd". Its work rule is research 01a1adec's: an unknown user and a wrong password do the same work, by the strategy's own counter.
import { hex, type Login } from "./login.ts";

/** One user a strategy knows: its username (an email), its mailbox and the password that opens it. */
export type Seed = { user: string; mailbox: string; password: string };
/** A strategy under test, built from seeds. */
export type Make = (seeds: Seed[]) => Promise<Login>;
/** Runs `work` and gives what the strategy did while it ran, in the strategy's own unit. */
export type Counter = <T>(work: () => Promise<T>) => Promise<{ value: T; work: number }>;
export type ClauseResult = { name: string; ok: boolean; work: number; detail?: string };

const randomHex = (n: number): string => hex(crypto.getRandomValues(new Uint8Array(n)).buffer);

/** Research 01a1adec: every clause gives its value; an unknown user does what a wrong password does, which the counter must see. */
export async function runContract(make: Make, count: Counter): Promise<ClauseResult[]> {
  const run = randomHex(4);
  const u = (s: string): string => `${run}-${s}@example.test`;
  const alice = randomHex(32);
  const bob = randomHex(32);
  const carol = `pässwörd-☃-${run}`;
  const dee = randomHex(32);
  const login = await make([
    { user: u("alice"), mailbox: "box-a", password: alice },
    { user: u("bob"), mailbox: "box-a", password: bob },
    { user: u("carol"), mailbox: "box-c", password: carol },
    { user: u("désirée"), mailbox: "box-d", password: dee },
  ]);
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
  await is("non-ASCII password reaches the check as given", u("carol"), carol, "box-c");
  await is("non-ASCII user", u("désirée"), dee, "box-d");
  await is(
    "a user holding CRLF and a command is only a key",
    `${u("alice")}\r\nFLUSHALL\r\n`,
    alice,
    null,
  );
  await is("a user with a space is only a key", `${u("alice")} x`, alice, null);
  await is("users are emails, so their case is folded", u("ALICE"), alice, "box-a");
  await is("others still work after all that", u("alice"), alice, "box-a");
  return results;
}
