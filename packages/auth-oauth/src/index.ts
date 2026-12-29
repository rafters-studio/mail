// A stub (RFC 7628): the place OAuth login will plug in. It refuses every login and reads nothing.

/**
 * A login by bearer token: the shape of `ImapStore.login` and `SubmitPorts.login`, with a token
 * where they take a password. It answers the mailbox, or null when the login is refused.
 */
export type OAuthLogin = (user: string, token: string) => Promise<string | null>;

/** The stub's login: it refuses every login, and neither parses, checks, logs nor stores the token. */
export const refuseLogin: OAuthLogin = async () => null;
