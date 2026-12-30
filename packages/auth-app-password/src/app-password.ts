// An app-password login (research 01a1adec): verify through better-auth's endpoint; the mailbox is the account's id, never the address (FR-MAIL-052).
/** What a key may do: resources, each with its actions, as platform-kit gives them. */
export type Permissions = Record<string, string[]>;
/** The verify call's input: the person's email and the password, with the host the call is made on. */
export type VerifyInput = {
  body: { email: string; password: string };
  headers: { host: string; "x-forwarded-proto": "https" };
};
/** The verify call's result (platform-kit#78): the account, and the key that logged in with what it may do. */
export type Verified = {
  user: { id: string };
  key: { id: string; permissions: Permissions };
};
/** The server-only verify endpoint of better-auth's app-password plugin, as mail takes it. */
export type VerifyApi = { verifyAppPassword(input: VerifyInput): Promise<Verified> };

// The second is better-auth's answer to a user that is no email address, or to an empty password.
const REFUSED: unknown[] = ["INVALID_APP_PASSWORD", "VALIDATION_ERROR"];

/** Research 01a1adec: only the verify call's own refusal is a wrong password; any other throw is a failure. */
function refused(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && REFUSED.includes(error.code)) return true;
  return (
    "body" in error &&
    typeof error.body === "object" &&
    error.body !== null &&
    "code" in error.body &&
    REFUSED.includes(error.body.code)
  );
}

/** Every action the login needs is among the key's. */
function allows(granted: Permissions, needed: Permissions): boolean {
  return Object.entries(needed).every(([resource, actions]) =>
    actions.every((action) => granted[resource]?.includes(action) === true),
  );
}

/**
 * Research 01a1adec: one verify call per attempt, whatever the answer. A refusal and a key
 * without `permission` give null; a failed call rejects. The deployer makes one login for
 * IMAP and one for submission, each with the permission its protocol needs.
 */
export function appPasswordLogin(
  api: VerifyApi,
  host: string,
  permission: Permissions,
): (user: string, password: string) => Promise<string | null> {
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
    return verified.user.id;
  };
}
