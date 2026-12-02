// The port every password strategy answers (research 01a1a4c4): "Hash the client's octets; generators hash UTF-8."
import { z } from "zod";

/** The function `imapObjects` and `submitObject` take: the mailbox, or null. */
export type Login = (user: string, password: string, address: string) => Promise<string | null>;

const hexOf = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));

export const entrySchema = z.object({
  user: z.string().min(1),
  mailbox: z.string().min(1),
  salt: hexOf(16),
  iterations: z.number().int().min(1).max(100_000),
  hash: hexOf(32),
});
export type Entry = z.output<typeof entrySchema>;

const DUMMY: Entry = {
  user: "-",
  mailbox: "-",
  salt: "00".repeat(16),
  iterations: 100_000,
  hash: "00".repeat(32),
};

/** The octets of a binary string, one per character, as the session hands text over. */
export function octets(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Bytes as lowercase hex. */
export function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Two strings compared through an HMAC of each under a key made for this call. */
export async function sameText(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  const expected = await crypto.subtle.sign("HMAC", key, encoder.encode(a));
  return crypto.subtle.verify("HMAC", key, expected, encoder.encode(b));
}

const fromHex = (h: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length: h.length / 2 }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));

/** Research 01a1a4c4: PBKDF2-SHA256 over the client's octets; `password` is binary text. */
export async function derive(
  password: string,
  saltHex: string,
  iterations: number,
): Promise<string> {
  const key = await crypto.subtle.importKey("raw", octets(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(saltHex), iterations },
    key,
    256,
  );
  return hex(bits);
}

/** Research 01a1a4c4: one hash per call whatever was found, so an unknown user costs what a wrong password does. */
export async function check(found: Entry | null, password: string): Promise<string | null> {
  const used = found ?? DUMMY;
  const same = await sameText(await derive(password, used.salt, used.iterations), used.hash);
  return same && found !== null ? found.mailbox : null;
}

/** An entry that checks `password`, given as binary text, under a new salt; strategies build their contract rows with it. */
export async function entryFor(user: string, mailbox: string, password: string): Promise<Entry> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
  return { user, mailbox, salt, iterations: 100_000, hash: await derive(password, salt, 100_000) };
}

/** Session text is binary, one character per octet, so a list's UTF-8 user is compared as its octets. */
export function binaryText(text: string): string {
  return String.fromCharCode(...new TextEncoder().encode(text));
}
