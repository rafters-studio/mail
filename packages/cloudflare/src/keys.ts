// Keys for stored mail (RFC 2104): "This document describes HMAC, a mechanism for message
// authentication using cryptographic hash functions." Every blob key, Message-ID hash and hold hash
// comes from one rule and one secret. The label keeps the uses apart, and the mailbox inside the
// HMAC gives the same bytes a different key in each, so one copy can be erased alone.
import { hex } from "./octets.ts";

/** HMAC-SHA256 of the label, a NUL, the mailbox, a NUL and the data, as lowercase hex. */
async function keyed(
  secret: string,
  label: string,
  mailbox: string,
  data: Uint8Array,
): Promise<string> {
  if (!secret) throw new Error("BLOB_SECRET is required");
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const head = encoder.encode(`${label}\0${mailbox}\0`);
  const whole = new Uint8Array(head.length + data.length);
  whole.set(head);
  whole.set(data, head.length);
  return hex(await crypto.subtle.sign("HMAC", key, whole));
}

/** The object's key: the mailbox in clear, then the keyed hash of the mailbox and the bytes. */
export async function blobKey(secret: string, mailbox: string, bytes: Uint8Array): Promise<string> {
  return `${mailbox}/${await keyed(secret, "blob", mailbox, bytes)}`;
}

/** What a row keeps in place of a Message-ID, or of a Message-ID and its Date. */
export async function messageIdHash(
  secret: string,
  mailbox: string,
  identity: string,
): Promise<string> {
  return keyed(secret, "message-id", mailbox, new TextEncoder().encode(identity));
}

/** The left side of a hold key, and of a Message-ID written in place of a bad one. */
export async function holdHash(
  secret: string,
  mailbox: string,
  input: Uint8Array,
): Promise<string> {
  return keyed(secret, "hold", mailbox, input);
}
