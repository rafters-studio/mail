// The session (RFC 3501 3): "Once the connection between client and server is established, an
// IMAP4rev1 connection is in one of four states." Each state is the set of commands it accepts
// (RFC 3501 6), so a command outside the current state's set is BAD; IDLE is a fifth reading
// mode inside the selected state (RFC 2177), and the logout state reads nothing.
import { fetchItems, load, UID_ITEM } from "./fetch.ts";
import { string, type Piece } from "./format.ts";
import type { Held, ImapStore, Opened } from "./index.ts";
import {
  MAX_LINE,
  MAX_LITERAL,
  readCommand,
  sequenceSet,
  text,
  type Command,
  type Value,
} from "./reader.ts";
import { hasFlag, searchTest } from "./search.ts";
import { chosen, contains, expunged, largestUid } from "./sequence.ts";
import { ranges, unranges, type Snapshot } from "./snapshot.ts";

/** RFC 3501 7.2.1: what this server advertises. */
export const CAPABILITIES = "IMAP4rev1 LITERAL+ IDLE UIDPLUS UNSELECT";

/** RFC 3501 2.3.2: the system flags a client may store (\Recent is the server's). */
const SYSTEM = ["\\Seen", "\\Answered", "\\Flagged", "\\Deleted", "\\Draft"];

/** Every command name this server knows, in any state. */
const KNOWN = new Set([
  "CAPABILITY",
  "NOOP",
  "LOGOUT",
  "LOGIN",
  "LIST",
  "LSUB",
  "STATUS",
  "SELECT",
  "EXAMINE",
  "CHECK",
  "CLOSE",
  "UNSELECT",
  "EXPUNGE",
  "SEARCH",
  "FETCH",
  "STORE",
  "UID",
  "IDLE",
]);

type Run = (cmd: Command) => Promise<void>;
type Sub = (tag: string, args: Value[], byUid: boolean) => Promise<void>;
type Phase = Snapshot["phase"];
/**
 * A state: how it reads the buffer (true when it consumed something), what a host change does, and
 * how it is saved.
 */
type State = { consume: () => Promise<boolean>; changed: () => Promise<void>; phase: () => Phase };
/** The selected mailbox as this session sees it: messages in UID order, sequence number = place + 1. */
type Box = {
  name: string;
  uidValidity: number;
  uidNext: number;
  readOnly: boolean;
  messages: Held[];
};

/** RFC 3501 2.3.2: a flag as stored, a system flag in its canonical case or a keyword atom; null when neither. */
function flagName(f: string): string | null {
  if (f.startsWith("\\")) return SYSTEM.find((s) => s.toLowerCase() === f.toLowerCase()) ?? null;
  // oxlint-disable-next-line no-control-regex -- an atom excludes the controls RFC 3501 9 names
  return /^[^\x00-\x20\x7f-\xff(){%*"\\\]]+$/.test(f) ? f : null;
}

/** RFC 3501 6.4.6: flags as one list or as flags separated by SP, each once; null when one is not storable. */
function storeFlags(args: Value[]): string[] | null {
  const [first, ...more] = args;
  const given = first?.kind === "list" && more.length === 0 ? first.items : args;
  const names = given.map((v) => flagName(text(v) ?? ""));
  return names.every((n) => n !== null)
    ? names.filter((f, i) => names.findIndex((g) => hasFlag([g], f)) === i)
    : null;
}

/** RFC 3501 6.3.8: "*" matches anything, "%" anything but the hierarchy delimiter "/"; INBOX ignores case. */
function matches(name: string, pattern: string): boolean {
  const re = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/%/g, "[^/]*");
  return new RegExp(`^${re}$`, /^inbox/i.test(pattern) ? "i" : "").test(name);
}

/** RFC 3501 5.1: INBOX in any case is INBOX; every other name is the store's as given. */
const mailboxName = (name: string): string => (name.toUpperCase() === "INBOX" ? "INBOX" : name);
/** The session's own copy of a held message, so the store's state is only read when asked. */
const copy = (h: Held): Held => ({ ...h, flags: [...h.flags] });
/** RFC 3501 7.4.2 FLAGS: a message's flags as a parenthesised list. */
const flagList = (h: Held): string => `FLAGS (${h.flags.join(" ")})`;
const EMPTY = new Uint8Array(0);

// RFC 3501 6.3.10: the STATUS items.
const STATUS_ITEMS = new Map<string, (o: Opened) => number>([
  ["MESSAGES", (o) => o.messages.length],
  ["UIDNEXT", (o) => o.uidNext],
  ["UIDVALIDITY", (o) => o.uidValidity],
  ["UNSEEN", (o) => o.messages.filter((h) => !hasFlag(h.flags, "\\Seen")).length],
]);

/**
 * RFC 3501 2.3.1.2: a view as saved. A message is in `flags` under exactly one list, copied because
 * FETCH and STORE change a view's flags in place; the same flags in another order are another entry.
 */
function savedView(account: string, box: Box): Omit<Extract<Phase, { name: "selected" }>, "name"> {
  const groups = new Map<string, { flags: string[]; uids: number[] }>();
  for (const { uid, flags } of box.messages) {
    if (flags.length === 0) continue;
    const key = flags.join(" ");
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { flags: [...flags], uids: [uid] });
    else group.uids.push(uid);
  }
  return {
    account,
    mailbox: box.name,
    uidValidity: box.uidValidity,
    uidNext: box.uidNext,
    readOnly: box.readOnly,
    uids: ranges(box.messages.map((h) => h.uid)),
    flags: [...groups.values()].map(({ flags, uids }): [string[], [number, number][]] => [
      flags,
      ranges(uids),
    ]),
  };
}

/**
 * RFC 3501 3, 6: one connection's session over a store, starting from `from`; strings in and out
 * are binary strings, and what goes out is the pieces of a response, for the host's one join.
 */
export function startSession(
  store: ImapStore,
  from: Snapshot,
): {
  restore: () => Promise<void>;
  snapshot: () => Snapshot;
  greeting: () => string;
  receive: (input: string) => Promise<Piece[]>;
  changed: () => Promise<Piece[]>;
  closed: () => boolean;
} {
  let out: Piece[] = [];
  let buffer = from.buffer;
  let granted = from.granted;
  let failures = from.failures;
  let dirty = from.dirty;
  let saved = from;
  /** RFC 3501 2.2.2: an untagged response or continuation, queued for the host. */
  const send = (...pieces: Piece[]): void => {
    out.push(...pieces);
  };
  /** RFC 3501 2.2.2: a command's tagged completion. */
  const reply = (tag: string, s: string): void => send(`${tag} ${s}\r\n`);
  /** Everything queued since the last call, handed to the host. */
  const take = (): Piece[] => {
    const pieces = out;
    out = [];
    return pieces;
  };
  /** RFC 3501 5.2: outside the selected state a mailbox change has nothing to report. */
  const nothing = async (): Promise<void> => {};

  /** RFC 3501 3.4: the logout state reads nothing more. */
  const loggedOut: State = {
    consume: async () => ((buffer = ""), false),
    changed: nothing,
    phase: () => ({ name: "logged-out" }),
  };
  let state: State = loggedOut;

  /** RFC 3501 2.2, 7.5: read the next command and run it if this state accepts it. */
  const commandState = (
    commands: Map<string, Run>,
    changed: () => Promise<void>,
    phase: () => Phase,
  ): State => ({
    changed,
    phase,
    consume: async () => {
      const r = readCommand(buffer);
      if (r.kind === "more") {
        // RFC 3501 7.5: "+" asks for a synchronising literal's octets, once per literal.
        if (r.literal > granted) {
          granted = r.literal;
          send("+ Ready\r\n");
        }
        return false;
      }
      if (r.kind === "fatal") {
        send(`* BYE ${r.why}\r\n`);
        buffer = "";
        state = loggedOut;
        return false;
      }
      buffer = buffer.slice(r.end);
      granted = 0;
      if (r.kind === "bad") {
        reply(r.tag, `BAD ${r.why}`);
        return true;
      }
      // Narrowed to "command", the last kind of Reading: a new kind fails to type-check here.
      const { tag, name } = r.command;
      const run = commands.get(name);
      if (run === undefined)
        reply(tag, KNOWN.has(name) ? `BAD ${name} not allowed now` : "BAD unknown command");
      else await run(r.command);
      return true;
    },
  });

  /** RFC 3501 6.1: the commands valid in any state. */
  const always = (): [string, Run][] => [
    [
      "CAPABILITY",
      async ({ tag }) => {
        send(`* CAPABILITY ${CAPABILITIES}\r\n`);
        reply(tag, "OK CAPABILITY completed");
      },
    ],
    ["NOOP", async ({ tag }) => reply(tag, "OK NOOP completed")],
    [
      "LOGOUT",
      async ({ tag }) => {
        send("* BYE logging out\r\n");
        state = loggedOut;
        reply(tag, "OK LOGOUT completed");
      },
    ],
  ];

  /** RFC 3501 6.2.3: LOGIN; the account the store returns is the only mailbox owner from here on. */
  const login: Run = async ({ tag, args }) => {
    const [user, password, ...extra] = args.map(text);
    if (typeof user !== "string" || typeof password !== "string" || extra.length > 0)
      return reply(tag, "BAD LOGIN needs a user and a password");
    const account = await store.login(user, password);
    if (account !== null) {
      state = authenticated(account);
      return reply(tag, `OK [CAPABILITY ${CAPABILITIES}] LOGIN completed`);
    }
    failures++;
    reply(tag, "NO [AUTHENTICATIONFAILED] Authentication failed");
    if (failures >= 3) {
      send("* BYE too many failed logins\r\n");
      state = loggedOut;
    }
  };

  /** RFC 3501 6.2: the not authenticated state. */
  const notAuthenticated = (): State =>
    commandState(new Map([...always(), ["LOGIN", login]]), nothing, () => ({
      name: "not-authenticated",
    }));

  /** RFC 3501 6.3: the commands of the authenticated state, which the selected state keeps. */
  const authCommands = (account: string): [string, Run][] => {
    /** RFC 3501 6.3.8, 6.3.9: LIST, and LSUB as LIST (every mailbox counts as subscribed). */
    const listing =
      (kind: string): Run =>
      async ({ tag, args }) => {
        const [ref, pattern, ...extra] = args.map(text);
        if (typeof ref !== "string" || typeof pattern !== "string" || extra.length > 0)
          return reply(tag, `BAD ${kind} needs a reference and a pattern`);
        // RFC 3501 6.3.8: an empty pattern asks for the hierarchy delimiter and the root.
        if (pattern === "") send(`* ${kind} (\\Noselect) "/" ""\r\n`);
        else
          for (const name of await store.mailboxes(account))
            if (matches(name, ref + pattern)) send(`* ${kind} () "/" ${string(name)}\r\n`);
        reply(tag, `OK ${kind} completed`);
      };
    /** RFC 3501 6.3.10: STATUS of the items asked, in the order asked, read fresh from the store. */
    const status: Run = async ({ tag, args }) => {
      const [nameArg, itemsArg, ...extra] = args;
      const name = text(nameArg);
      const wanted =
        itemsArg?.kind === "list" ? itemsArg.items.map((v) => text(v)?.toUpperCase() ?? "") : [];
      const counts = wanted.map((w) => STATUS_ITEMS.get(w));
      if (
        name === null ||
        wanted.length === 0 ||
        extra.length > 0 ||
        !counts.every((c) => c !== undefined)
      )
        return reply(tag, "BAD STATUS needs a mailbox and items");
      const mailbox = mailboxName(name);
      const opened = await store.open(account, mailbox);
      if (opened === null) return reply(tag, "NO [NONEXISTENT] no such mailbox");
      send(
        `* STATUS ${string(mailbox)} (${counts.map((c, i) => `${wanted[i]} ${c(opened)}`).join(" ")})\r\n`,
      );
      reply(tag, "OK STATUS completed");
    };
    /** RFC 3501 6.3.1, 6.3.2: SELECT and EXAMINE; a failed one leaves no mailbox selected. */
    const open =
      (verb: string, readOnly: boolean): Run =>
      async ({ tag, args }) => {
        const [arg, ...extra] = args;
        const name = text(arg);
        if (name === null || extra.length > 0)
          return reply(tag, `BAD ${verb} needs a mailbox name`);
        state = authenticated(account);
        const mailbox = mailboxName(name);
        const opened = await store.open(account, mailbox);
        if (opened === null) return reply(tag, "NO [NONEXISTENT] no such mailbox");
        const box: Box = {
          name: mailbox,
          uidValidity: opened.uidValidity,
          uidNext: opened.uidNext,
          readOnly,
          messages: opened.messages.map(copy),
        };
        send(`* ${box.messages.length} EXISTS\r\n* 0 RECENT\r\n* FLAGS (${SYSTEM.join(" ")})\r\n`);
        send(`* OK [PERMANENTFLAGS (${readOnly ? "" : `${SYSTEM.join(" ")} \\*`})] flags\r\n`);
        const unseen = box.messages.findIndex((h) => !hasFlag(h.flags, "\\Seen"));
        if (unseen !== -1) send(`* OK [UNSEEN ${unseen + 1}] first unseen\r\n`);
        send(
          `* OK [UIDVALIDITY ${box.uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${box.uidNext}] next UID\r\n`,
        );
        dirty = false;
        state = selected(account, box);
        reply(tag, `OK [${readOnly ? "READ-ONLY" : "READ-WRITE"}] ${verb} completed`);
      };
    return [
      ["LIST", listing("LIST")],
      ["LSUB", listing("LSUB")],
      ["STATUS", status],
      ["SELECT", open("SELECT", false)],
      ["EXAMINE", open("EXAMINE", true)],
    ];
  };

  /** RFC 3501 6.3: the authenticated state. */
  const authenticated = (account: string): State =>
    commandState(new Map([...always(), ...authCommands(account)]), nothing, () => ({
      name: "authenticated",
      account,
    }));

  /** RFC 3501 6.4: the selected state; a host change is held for the next command that may report it. */
  const selected = (account: string, box: Box): State =>
    commandState(
      new Map([...always(), ...authCommands(account), ...selectedCommands(account, box)]),
      async () => {
        dirty = true;
      },
      () => ({ name: "selected", ...savedView(account, box) }),
    );

  /** RFC 3501 7.4.1: one "* n EXPUNGE" per number, in order. */
  const expungeLines = (numbers: number[]): void => {
    for (const n of numbers) send(`* ${n} EXPUNGE\r\n`);
  };

  /**
   * RFC 3501 7.4.1, 7.3.1, 7.4.2: what changed in the store since the view was taken, as EXPUNGE,
   * then FETCH FLAGS, then EXISTS; a mailbox that is gone reads as empty.
   */
  const sync = async (account: string, box: Box): Promise<void> => {
    if (!dirty) return;
    dirty = false;
    const opened = (await store.open(account, box.name)) ?? {
      uidValidity: box.uidValidity,
      uidNext: box.uidNext,
      messages: [],
    };
    const before = new Map(box.messages.map((h) => [h.uid, h.flags.join(" ")]));
    const now = new Set(opened.messages.map((h) => h.uid));
    expungeLines(
      expunged(
        box.messages,
        new Set(box.messages.filter((h) => !now.has(h.uid)).map((h) => h.uid)),
      ),
    );
    const kept = opened.messages.filter((h) => before.has(h.uid)).map(copy);
    for (const [i, h] of kept.entries())
      if (before.get(h.uid) !== h.flags.join(" ")) send(`* ${i + 1} FETCH (${flagList(h)})\r\n`);
    const arrived = opened.messages.filter((h) => !before.has(h.uid)).map(copy);
    box.messages = [...kept, ...arrived];
    box.uidNext = opened.uidNext;
    if (arrived.length > 0) send(`* ${box.messages.length} EXISTS\r\n`);
  };

  /** RFC 2177 3: IDLE reads one line, which ends it; host changes are sent as they come. */
  const idling = (account: string, box: Box, tag: string): State => ({
    changed: async () => {
      dirty = true;
      await sync(account, box);
    },
    phase: () => ({ name: "idling", tag, ...savedView(account, box) }),
    consume: async () => {
      const lf = buffer.indexOf("\n");
      // RFC 3501 2.2: a line is read to its end; one that never ends is cut off as in framing.
      if (lf === -1 && buffer.length > MAX_LINE) {
        send("* BYE line too long\r\n");
        buffer = "";
        state = loggedOut;
      }
      if (lf === -1) return false;
      const line = buffer.slice(0, lf).replace(/\r$/, "");
      buffer = buffer.slice(lf + 1);
      state = selected(account, box);
      reply(tag, line.toUpperCase() === "DONE" ? "OK IDLE terminated" : "BAD expected DONE");
      return true;
    },
  });

  /** RFC 3501 6.4: the commands of the selected state, over its view of the mailbox. */
  const selectedCommands = (account: string, box: Box): [string, Run][] => {
    /**
     * RFC 3501 6.4.3: asks the store to remove the \Deleted messages `pick` names; those it removed
     * leave the view, and their EXPUNGE numbers are given.
     */
    const removeDeleted = async (pick: (h: Held) => boolean): Promise<number[]> => {
      const marked = box.messages
        .filter((h) => hasFlag(h.flags, "\\Deleted") && pick(h))
        .map((h) => h.uid);
      const gone = new Set(await store.expunge(account, box.name, marked));
      const numbers = expunged(box.messages, gone);
      box.messages = box.messages.filter((h) => !gone.has(h.uid));
      return numbers;
    };

    /** RFC 3501 6.4.5, 6.4.8: FETCH; a body item without PEEK sets \Seen and reports the new flags. */
    const fetch: Sub = async (tag, args, byUid) => {
      const [setArg, itemsArg, ...extra] = args;
      const set = sequenceSet(text(setArg) ?? "");
      const asked = fetchItems(itemsArg);
      if (set === null || asked === null || extra.length > 0)
        return reply(tag, "BAD FETCH needs a sequence set and items");
      const items = byUid && !asked.some((i) => i.name === "UID") ? [UID_ITEM, ...asked] : asked;
      const body = items.some((i) => i.body);
      const seen = items.some((i) => i.seen) && !box.readOnly;
      const flagsAsked = items.some((i) => i.name === "FLAGS");
      // The implicit FLAGS goes before the first body item, so before any literal (and after a
      // UID asked first); it is only added when a body item without PEEK was asked.
      const flagsAt = items.findIndex((i) => i.body);
      const picked = chosen(set, box.messages, byUid);
      let gone = 0;
      for (const { seq, message: held } of picked) {
        const octets = body ? await store.bytes(account, box.name, held.uid) : EMPTY;
        // RFC 2180 4.1: a message another session expunged, not yet reported here, is left out.
        if (octets === null) {
          gone++;
          continue;
        }
        // Asked whatever the view says, since another client may have taken \Seen off since.
        let marks = false;
        if (seen) {
          const now = await store.setFlags(account, box.name, held.uid, "add", ["\\Seen"]);
          marks = now.join(" ") !== held.flags.join(" ");
          held.flags = [...now];
        }
        const fetched = { held, message: load(octets) };
        const parts = items.map((i) => i.render(fetched));
        if (marks && !flagsAsked) parts.splice(flagsAt, 0, [flagList(held)]);
        send(`* ${seq} FETCH (`, ...parts.flatMap((p, i) => (i === 0 ? p : [" ", ...p])), ")\r\n");
      }
      // RFC 2180 4.1: a tagged NO tells the client to send NOOP, where it hears the EXPUNGE.
      if (gone > 0 && gone === picked.length)
        return reply(tag, "NO requested messages no longer exist");
      reply(tag, `OK ${byUid ? "UID " : ""}FETCH completed`);
    };

    /** RFC 3501 6.4.6: STORE FLAGS, +FLAGS, -FLAGS, each optionally .SILENT. */
    const storeCommand: Sub = async (tag, args, byUid) => {
      const [setArg, itemArg, ...flagArgs] = args;
      const set = sequenceSet(text(setArg) ?? "");
      const mode = /^([+-]?)FLAGS(\.SILENT)?$/i.exec(text(itemArg) ?? "");
      const flags = storeFlags(flagArgs);
      if (set === null || mode === null || flags === null)
        return reply(tag, "BAD STORE needs a sequence set, an item and flags");
      if (box.readOnly) return reply(tag, "NO [READ-ONLY] mailbox is read-only");
      const sign = mode[1];
      const silent = mode[2] !== undefined;
      const change = sign === "+" ? "add" : sign === "-" ? "remove" : "replace";
      // What a .SILENT client knows the message holds: its own view with its own change.
      const next =
        sign === "+"
          ? (old: string[]): string[] => [...old, ...flags.filter((f) => !hasFlag(old, f))]
          : sign === "-"
            ? (old: string[]): string[] => old.filter((f) => !hasFlag(flags, f))
            : (): string[] => [...flags];
      for (const { seq, message: held } of chosen(set, box.messages, byUid)) {
        const now = await store.setFlags(account, box.name, held.uid, change, flags);
        // Under .SILENT the view leaves out what another client changed, so the next sync tells it.
        held.flags = silent ? next(held.flags) : [...now];
        if (!silent)
          send(`* ${seq} FETCH (${byUid ? `UID ${held.uid} ` : ""}${flagList(held)})\r\n`);
      }
      reply(tag, `OK ${byUid ? "UID " : ""}STORE completed`);
    };

    /** RFC 3501 6.4.4, 6.4.8: SEARCH, answered with sequence numbers or UIDs. */
    const search: Sub = async (tag, args, byUid) => {
      const test = searchTest(args, box.messages);
      if (test === null) return reply(tag, "BAD bad search key");
      const hits = box.messages.map((held, i) => ({ seq: i + 1, held })).filter(test);
      send(`* SEARCH${hits.map(({ seq, held }) => ` ${byUid ? held.uid : seq}`).join("")}\r\n`);
      reply(tag, `OK ${byUid ? "UID " : ""}SEARCH completed`);
    };

    /** RFC 4315 2.1: UID EXPUNGE removes only the \Deleted messages of the UID set. */
    const uidExpunge: Sub = async (tag, args) => {
      const [setArg, ...extra] = args;
      const set = sequenceSet(text(setArg) ?? "");
      if (set === null || extra.length > 0) return reply(tag, "BAD UID EXPUNGE needs a UID set");
      if (box.readOnly) return reply(tag, "NO [READ-ONLY] mailbox is read-only");
      const largest = largestUid(box.messages);
      expungeLines(await removeDeleted((h) => contains(set, h.uid, largest)));
      reply(tag, "OK UID EXPUNGE completed");
    };

    const UID_COMMANDS = new Map<string, Sub>([
      ["FETCH", fetch],
      ["STORE", storeCommand],
      ["SEARCH", search],
      ["EXPUNGE", uidExpunge],
    ]);

    // FETCH, STORE and SEARCH by sequence number report no held change: an EXPUNGE then would
    // renumber what the client just named (RFC 3501 7.4.1). Every other command here may.
    return [
      [
        "NOOP",
        async ({ tag }) => {
          await sync(account, box);
          reply(tag, "OK NOOP completed");
        },
      ],
      [
        "CHECK",
        async ({ tag }) => {
          await sync(account, box);
          reply(tag, "OK CHECK completed");
        },
      ],
      [
        "CLOSE",
        async ({ tag }) => {
          // RFC 3501 6.4.2: CLOSE expunges silently, and only a mailbox opened read-write.
          if (!box.readOnly) await removeDeleted(() => true);
          state = authenticated(account);
          reply(tag, "OK CLOSE completed");
        },
      ],
      [
        "UNSELECT",
        async ({ tag }) => {
          state = authenticated(account);
          reply(tag, "OK UNSELECT completed");
        },
      ],
      [
        "EXPUNGE",
        async ({ tag }) => {
          await sync(account, box);
          if (box.readOnly) return reply(tag, "NO [READ-ONLY] mailbox is read-only");
          expungeLines(await removeDeleted(() => true));
          reply(tag, "OK EXPUNGE completed");
        },
      ],
      ["SEARCH", ({ tag, args }) => search(tag, args, false)],
      ["FETCH", ({ tag, args }) => fetch(tag, args, false)],
      ["STORE", ({ tag, args }) => storeCommand(tag, args, false)],
      [
        "UID",
        async ({ tag, args }) => {
          const [sub, ...rest] = args;
          const run = UID_COMMANDS.get(text(sub)?.toUpperCase() ?? "");
          if (run === undefined) return reply(tag, "BAD UID needs FETCH, STORE, SEARCH or EXPUNGE");
          await sync(account, box);
          await run(tag, rest, true);
        },
      ],
      [
        "IDLE",
        async ({ tag }) => {
          send("+ idling\r\n");
          state = idling(account, box, tag);
          await sync(account, box);
        },
      ],
    ];
  };

  /**
   * Form 01a19daa: the state as of this call's end. While not authenticated no bytes are saved,
   * since a partial LOGIN can hold a password.
   */
  const capture = (): void => {
    const phase = state.phase();
    const secret = phase.name === "not-authenticated";
    saved = {
      v: 1,
      buffer: secret ? "" : buffer,
      granted: secret ? 0 : granted,
      failures,
      dirty,
      phase,
    };
  };

  /**
   * RFC 3501 2.3.1.2: rebuilds a saved view. A message's date and size are the store's, even if since
   * expunged; its flags are what the client was told, which the next sync compares against.
   */
  const restore = async (): Promise<void> => {
    const { phase } = from;
    if (phase.name !== "selected" && phase.name !== "idling") return;
    const uids = unranges(phase.uids);
    const held = await store.held(phase.account, phase.mailbox, uids);
    if (held.length !== uids.length)
      throw new RangeError(`held gave ${held.length} messages of ${uids.length}`);
    const told = new Map(
      phase.flags.flatMap(([flags, given]) =>
        unranges(given).map((uid): [number, string[]] => [uid, flags]),
      ),
    );
    const box: Box = {
      name: phase.mailbox,
      uidValidity: phase.uidValidity,
      uidNext: phase.uidNext,
      readOnly: phase.readOnly,
      messages: held.map((h) => ({ ...h, flags: [...(told.get(h.uid) ?? [])] })),
    };
    state =
      phase.name === "selected"
        ? selected(phase.account, box)
        : idling(phase.account, box, phase.tag);
  };

  // A saved view comes back in restore(), the first queued call; until then the session is open.
  state =
    from.phase.name === "logged-out"
      ? loggedOut
      : from.phase.name === "authenticated"
        ? authenticated(from.phase.account)
        : notAuthenticated();
  return {
    restore,
    snapshot: () => saved,
    greeting: () => `* OK [CAPABILITY ${CAPABILITIES}] IMAP4rev1 ready\r\n`,
    receive: async (input) => {
      buffer += input;
      while (await state.consume());
      // Checked after the loop, so a frame of many whole commands is answered, not refused.
      if (buffer.length > MAX_LITERAL + MAX_LINE) {
        send("* BYE command too long\r\n");
        buffer = "";
        state = loggedOut;
      }
      capture();
      return take();
    },
    changed: async () => {
      await state.changed();
      capture();
      return take();
    },
    closed: () => state === loggedOut,
  };
}
