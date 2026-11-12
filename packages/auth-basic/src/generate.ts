// A password that is generated (reflection 01a1a48e): "passwords are generated and long, never chosen".
import { binaryText, derive, type Entry, hex } from "./login.ts";

const randomHex = (bytes: number): string =>
  hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);

/** Reflection 01a1a48e: 32 random bytes as hex, and the entry that checks it. */
export async function makeEntry(
  user: string,
  mailbox: string,
): Promise<{ password: string; entry: Entry }> {
  const password = randomHex(32);
  const salt = randomHex(16);
  return {
    password,
    entry: {
      user,
      mailbox,
      salt,
      iterations: 100_000,
      hash: await derive(binaryText(password), salt, 100_000),
    },
  };
}

/** The command: the password once, the entry, and what to do next on stderr. It gives the exit code. */
export async function runEntryCommand(
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const [user, mailbox, ...extra] = args;
  if (!user || !mailbox || extra.length > 0) {
    err("usage: mail-auth-basic-entry <user> <mailbox>");
    return 2;
  }
  const { password, entry } = await makeEntry(user, mailbox);
  out(`password: ${password}`);
  out(`entry: ${JSON.stringify(entry)}`);
  err(
    "Save the password now: it is not stored and cannot be shown again. Add the entry to the MAIL_LOGINS secret and redeploy.",
  );
  return 0;
}
