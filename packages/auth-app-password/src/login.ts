// The port every login strategy answers: the mailbox the credentials open, or null.

/** The function `imapObjects` and `submitObject` take: the mailbox, or null. */
export type Login = (user: string, password: string, address: string) => Promise<string | null>;

/** Bytes as lowercase hex. */
export function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
