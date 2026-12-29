// The session's own rules that no golden shows: how a failing store ends it, and how much it buffers.
import { expect, test } from "vite-plus/test";
import { CAPABILITIES, createImapSession } from "../../src/imap/index.ts";
import { binary } from "../../src/read/index.ts";
import { latin1 } from "./record.ts";
import { memoryStore } from "./store.ts";

const LOGIN = 'L1 LOGIN sean@rafters.studio "pa ss\\"word"\r\n';

test("a store call that rejects rejects that session call and every later one", async () => {
  const down = new Error("the store is down");
  const session = createImapSession({
    store: { ...memoryStore(), open: () => Promise.reject(down) },
  });
  expect(binary(await session.receive(latin1(LOGIN)))).toBe(
    `L1 OK [CAPABILITY ${CAPABILITIES}] LOGIN completed\r\n`,
  );
  await expect(session.receive(latin1("L2 SELECT INBOX\r\n"))).rejects.toBe(down);
  await expect(session.receive(latin1("L3 NOOP\r\n"))).rejects.toBe(down);
});

test("whole pipelined commands are answered however many arrive in one call", async () => {
  const session = createImapSession({ store: memoryStore() });
  const answer = binary(await session.receive(latin1("N NOOP\r\n".repeat(200_000))));
  expect(answer).toBe("N OK NOOP completed\r\n".repeat(200_000));
  expect(session.closed()).toBe(false);
});

test("one command buffered past MAX_LITERAL plus MAX_LINE gets the BYE and leaves no buffer", async () => {
  const literal = `{${1 << 19}+}\r\n${"x".repeat(1 << 19)} `;
  const session = createImapSession({ store: memoryStore() });
  const bye = binary(await session.receive(latin1(`M LIST ${literal.repeat(3)}`)));
  expect(bye).toBe("* BYE command too long\r\n");
  expect(session.closed()).toBe(true);
  expect(session.snapshot().buffer).toBe("");
});
