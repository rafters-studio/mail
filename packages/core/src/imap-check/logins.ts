// packages/cloudflare/src/imap-logins.ts
type D1Like = { prepare(sql: string): unknown }; // the existing D1Like, from ./d1.ts
export type Logins = {
  verify(user: string, password: string, address: string, now: Date): Promise<string | null>;
};
export declare function d1Logins(db: D1Like): Logins;
// password is binary text, one char per octet, as the session hands it over.
export declare function hashPassword(password: string, salt: Uint8Array): Promise<string>;
