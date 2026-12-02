// An app-password login (research 01a1adec): verify through better-auth's endpoint, map the account to its mailbox.
import type { Login } from "./login.ts";

/** What a key may do: resources, each with its actions, as platform-kit gives them. */
export type Permissions = Record<string, string[]>;
/** The verify call's input: the person's email and the password, with the host the call is made on. */
export type VerifyInput = {
  body: { email: string; password: string };
  headers: { host: string; "x-forwarded-proto": "https" };
};
/** The verify call's result (platform-kit#78): the account, and the key that logged in with what it may do. */
export type Verified = {
  user: { id: string; email: string };
  key: { id: string; permissions: Permissions };
};
/** The server-only verify endpoint of better-auth's app-password plugin, as mail takes it. */
export type VerifyApi = { verifyAppPassword(input: VerifyInput): Promise<Verified> };
/** Mail's directory port: the mailbox an account's address opens, or null. */
export type MailboxOf = (account: { id: string; email: string }) => Promise<string | null>;

const REFUSED = "INVALID_APP_PASSWORD";

/** Research 01a1ae19: only the verify call's own refusal is a wrong password; any other throw is a failure. */
function refused(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && error.code === REFUSED) return true;
  return (
    "body" in error &&
    typeof error.body === "object" &&
    error.body !== null &&
    "code" in error.body &&
    error.body.code === REFUSED
  );
}

/** Every action the login needs is among the key's. */
function allows(granted: Permissions, needed: Permissions): boolean {
  return Object.entries(needed).every(([resource, actions]) =>
    actions.every((action) => granted[resource]?.includes(action) === true),
  );
}

/**
 * Research 01a1adec: one verify call per attempt, whatever the answer. A refusal, a key without
 * `permission` and an account with no mailbox all give null; a failed call rejects. The deployer
 * makes one login for IMAP and one for submission, each with the permission its protocol needs.
 */
export function appPasswordLogin(
  api: VerifyApi,
  host: string,
  mailboxOf: MailboxOf,
  permission: Permissions,
): Login {
  return async (user, password) => {
    let verified: Verified;
    try {
      verified = await api.verifyAppPassword({
        body: { email: user.toLowerCase(), password },
        headers: { host, "x-forwarded-proto": "https" },
      });
    } catch (error) {
      if (refused(error)) return null;
      throw error;
    }
    if (!allows(verified.key.permissions, permission)) return null;
    return mailboxOf(verified.user);
  };
}
