// The bytes' own name (FIPS 180-4): "This standard specifies hash algorithms that can be used to
// generate digests of messages." A notice's Message-ID is named by a SHA-256, so a retry's notice has
// the same id.

/**
 * FIPS 180-4 SHA-256 as lowercase hex. The copy is a `Uint8Array<ArrayBuffer>`, which
 * `crypto.subtle.digest` takes and a caller's view over a shared buffer is not.
 */
export async function digest(raw: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(raw));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
