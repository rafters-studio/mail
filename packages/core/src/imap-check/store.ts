// packages/core/src/imap/index.ts, changed. Held and Opened stay as they are.
import type { Snapshot } from "./snapshot.ts";
type Held = { uid: number; flags: string[]; internalDate: Date; size: number };
type Opened = { uidValidity: number; uidNext: number; messages: Held[] };
export type ImapStore = {
  login(user: string, password: string): Promise<string | null>;
  mailboxes(account: string): Promise<string[]>;
  open(account: string, mailbox: string): Promise<Opened | null>;
  // Added: the named messages, in the order named, including any since expunged.
  held(account: string, mailbox: string, uids: number[]): Promise<Held[]>;
  bytes(account: string, mailbox: string, uid: number): Promise<Uint8Array | null>;
  setFlags(account: string, mailbox: string, uid: number, flags: string[]): Promise<void>;
  expunge(account: string, mailbox: string, uids: number[]): Promise<void>;
};
export type ImapSession = {
  greeting(): Uint8Array;
  receive(bytes: Uint8Array): Promise<Uint8Array>;
  changed(): Promise<Uint8Array>;
  closed(): boolean;
  snapshot(): Snapshot;
};
export declare function createImapSession(env: {
  store: ImapStore;
  resume?: unknown; // parsed with snapshotSchema
}): ImapSession;
