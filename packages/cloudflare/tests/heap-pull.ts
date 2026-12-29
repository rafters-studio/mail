// Scenarios 20 and 22 of imap.feature, in a child process with a 128 MB heap: a mailbox pulls a 25 MiB
// delivery of each hostile shape and a good one after them; a mail app logs in, selects INBOX and
// fetches each hostile message whole. It says what SELECT answered, which messages the mailbox holds,
// and how each fetch ended.
import { createImapSession, type ImapStore } from "../../core/src/imap/index.ts";
import { hostile, type Shape } from "../../core/tests/hostile.ts";
import { box, idAt, mail } from "./imap-world.ts";

const T = 0x019cafbf0000;
const SHAPES: Shape[] = ["fields", "folded", "parts", "empty"];
const b = box();
for (const [i, shape] of SHAPES.entries()) b.deliver(idAt(T + i, i), hostile(shape));
b.deliver(idAt(T + SHAPES.length, SHAPES.length), mail("good@x"));

const store: ImapStore = {
  login: async () => "account",
  mailboxes: async () => ["INBOX"],
  open: (_account, mailbox) => b.object.open(mailbox, "session"),
  held: (_account, _mailbox, uids) => b.object.held(uids),
  bytes: (_account, _mailbox, uid) => b.object.bytes(uid),
  setFlags: (_account, _mailbox, uid, change, flags) => b.object.setFlags(uid, change, flags),
  expunge: (_account, _mailbox, uids) => b.object.expunge(uids),
};
const session = createImapSession({ store });
const command = (line: string) => session.receive(new TextEncoder().encode(`${line}\r\n`));
await command("A1 LOGIN u p");
const selected = new TextDecoder("latin1").decode(await command("A2 SELECT INBOX"));
const held = b.rows("SELECT mid_hash FROM messages ORDER BY delivery").map((r) => r["mid_hash"]);

const fetched = [];
for (const [i, shape] of SHAPES.entries()) {
  const response = await command(`A3 FETCH ${i + 1} BODY.PEEK[]`);
  const head = new TextDecoder("latin1").decode(response.subarray(0, 512));
  const literal = /\{(\d+)\}\r\n/.exec(head);
  const size = literal === null ? 0 : Number(literal[1]);
  const at = literal === null ? 0 : literal.index + literal[0].length;
  const tail = new TextDecoder("latin1").decode(response.subarray(-40));
  fetched.push({
    shape,
    completed: tail.endsWith("A3 OK FETCH completed\r\n"),
    same: Buffer.compare(response.subarray(at, at + size), hostile(shape)) === 0,
  });
}
console.log(JSON.stringify({ selected, held, fetched }));
