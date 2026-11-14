// packages/core/src/submit/index.ts
import { z } from "zod";
import type { Outcome } from "../send/index.ts";

export const submitSnapshotSchema = z.strictObject({
  v: z.literal(1),
  failures: z.number().int().min(0),
  phase: z.discriminatedUnion("name", [
    z.strictObject({ name: z.literal("not-authenticated") }),
    z.strictObject({ name: z.literal("ready"), mailbox: z.string().min(1) }),
    z.strictObject({
      name: z.literal("envelope"),
      mailbox: z.string().min(1),
      from: z.string().nullable(),
      to: z.array(z.string()),
    }),
    z.strictObject({ name: z.literal("data"), mailbox: z.string().min(1) }),
    z.strictObject({ name: z.literal("closed") }),
  ]),
});
export type SubmitSnapshot = z.infer<typeof submitSnapshotSchema>;

export type SubmitInput = {
  mailbox: string;
  from: string; // the one From: address as written, whatever MAIL FROM said (see The envelope)
  to: string[];
  bytes: Uint8Array; // as sent: Bcc gone, any missing field written
  holdKey: string; // a MessageId, see The hold
  blobKey: string; // "sha256/" and the hex digest of bytes
  messageId: string; // the visible Message-ID, for the submissions row
  subject: string; // decoded and normalised, as Notices says
};
export type SubmitPorts = {
  // Binary text, as IMAP's login has it. Returns the mailbox, or null. A throw answers 454.
  login(user: string, password: string): Promise<string | null>;
  // Is this the row findMailbox would use, tagged then untagged, enabled, on this mailbox?
  // A postmaster or catch-all fallback grants nothing. A throw answers 451.
  mayUse(mailbox: string, address: string): Promise<boolean>;
  // Sends and keeps. One Outcome per recipient, in envelope order, a held one from its recorded row.
  // Never throws for a provider's answer. May throw TypeError for input the sender refuses.
  submit(input: SubmitInput): Promise<Outcome[]>;
  // Delivers a notice to the mailbox's INBOX. A throw is logged by the session and never changes a reply.
  notify(mailbox: string, bytes: Uint8Array, to: string): Promise<void>;
};
export type SubmitSession = {
  greeting(): Uint8Array;
  receive(bytes: Uint8Array): Promise<Uint8Array>;
  closed(): boolean;
  snapshot(): SubmitSnapshot;
};
export declare function createSubmission(env: {
  ports: SubmitPorts;
  hostname: string;
  resume?: unknown;
  random?: (into: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
  now?: () => Date;
  limits?: { maxSize?: number; maxRecipients?: number }; // 26_214_000 and 50
}): SubmitSession;
