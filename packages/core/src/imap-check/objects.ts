// packages/cloudflare/src/imap-objects.ts
type D1Like = { prepare(sql: string): unknown }; // the existing D1Like, from ./d1.ts
export type R2ObjectLike = { arrayBuffer(): Promise<ArrayBuffer> };
// A new type, since the existing R2Like has put alone and its fakes must keep working.
export type R2Reader = { get(key: string): Promise<R2ObjectLike | null> };
export type SocketLike = {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
};
export type SqlLike = {
  exec(sql: string, ...values: (string | number | Uint8Array | null)[]): Iterable<Record<string, unknown>>;
};
export type DurableObjectStateLike = {
  readonly id: { readonly name?: string; toString(): string };
  readonly storage: {
    readonly sql: SqlLike;
    transactionSync<T>(run: () => T): T;
    deleteAll(): Promise<void>;
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
  acceptWebSocket(socket: SocketLike): void;
  getWebSockets(): SocketLike[];
};
// RPC results are unknown here and parsed with the core's schemas where they are read.
export type SessionStub = { fetch(request: Request): Promise<Response>; changed(): Promise<unknown> };
export type MailboxStub = {
  open(mailbox: string, session: string): Promise<unknown>;
  held(uids: number[]): Promise<unknown>;
  bytes(uid: number): Promise<unknown>;
  setFlags(uid: number, flags: string[]): Promise<unknown>;
  expunge(uids: number[]): Promise<unknown>;
  forget(session: string): Promise<unknown>;
  ping(): Promise<unknown>;
};
export type NamespaceOf<S> = {
  idFromName(name: string): unknown;
  idFromString(hex: string): unknown;
  newUniqueId(): unknown;
  get(id: unknown): S;
};
export type ImapBindings = {
  MAIL_DB: D1Like;
  MAIL_BLOBS: R2Reader;
  IMAP_SESSION: NamespaceOf<SessionStub>;
  IMAP_MAILBOX: NamespaceOf<MailboxStub>;
  BRIDGE_SECRET: string;
};
export declare function imapObjects<C extends DurableObjectStateLike, E extends ImapBindings>(
  Base: abstract new (ctx: C, env: E) => object,
): { ImapSession: unknown; ImapMailbox: unknown };
