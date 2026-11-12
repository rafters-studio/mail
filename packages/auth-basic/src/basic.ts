// A password list in a platform secret (research 01a1a4c4): "Basic has no revocation event."
import { binaryText, check, type Entry, entrySchema, type Login } from "./login.ts";

/** Research 01a1a4c4: the list is read on each login; a row that is not an entry is skipped, and the first match wins. */
export function basicStrategy(list: () => string): Login {
  return async (user, password) => {
    const raw: unknown = JSON.parse(list());
    const rows: unknown[] = Array.isArray(raw) ? raw : [];
    const found: Entry | undefined = rows
      .map((row) => entrySchema.safeParse(row))
      .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
      .find((entry) => binaryText(entry.user) === user);
    return check(found ?? null, password);
  };
}
