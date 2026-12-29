import { describe, expect, test } from "vite-plus/test";
import { streamConnection } from "../../src/send/index.ts";
import { expire, heldDeadline, pending } from "../deadline.ts";
import { octets, scripted, scriptedConnection } from "./script.ts";

describe("streamConnection", () => {
  test("a read past its timeout gives null, and null stays", async () => {
    const conn = streamConnection(scripted([]).streams, {
      timeoutMs: 20,
      deadline: heldDeadline("quiet"),
    });
    const first = conn.line();
    expect(pending("quiet")).toEqual([{ ms: 20, reason: "no answer within 20 ms" }]);
    expire("quiet");
    expect(await first).toBeNull();
    expect(await conn.line()).toBeNull();
    expect(pending("quiet")).toEqual([]);
  });

  test("one timeout bounds a whole line, however many chunks it comes in", async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const conn = streamConnection(
      { readable, writable: new WritableStream(), close: async () => undefined },
      { timeoutMs: 50, deadline: heldDeadline("slow") },
    );
    const trickled = conn.line();
    for (let i = 0; i < 10; i += 1) {
      controller?.enqueue(octets("x"));
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(pending("slow")).toEqual([{ ms: 50, reason: "no answer within 50 ms" }]);
    expire("slow");
    expect(await trickled).toBeNull();
  });

  test("a write past its timeout throws", async () => {
    const writable = new WritableStream<Uint8Array>({ write: () => new Promise(() => undefined) });
    const conn = streamConnection(
      { readable: new ReadableStream(), writable, close: async () => undefined },
      { timeoutMs: 20, deadline: heldDeadline("write") },
    );
    const written = conn.write(octets("x"));
    written.catch(() => undefined);
    expect(pending("write")).toEqual([{ ms: 20, reason: "no answer within 20 ms" }]);
    expire("write");
    await expect(written).rejects.toThrow("no answer within 20 ms");
  });

  test.each([false, true])(
    "a line of maxLine bytes is read, and a longer one closes for good (bytewise %s)",
    async (bytewise) => {
      const exact = "x".repeat(8);
      const { streams } = scripted([{ server: `${exact}\r\n${exact}x\r\ngood\r\n` }], bytewise);
      const conn = streamConnection(streams, { maxLine: 8 });
      expect([await conn.line(), await conn.line(), await conn.line()]).toEqual([
        exact,
        null,
        null,
      ]);
    },
  );

  test("only CRLF ends a line, and bytes that do not decode become text", async () => {
    const { conn } = scriptedConnection([{ server: "a\nb\r\n\xff\xfe\r\n" }]);
    expect(await conn.line()).toBe("a\nb");
    expect(await conn.line()).toBe("��");
  });

  test("close closes the streams it was given", async () => {
    let closed = 0;
    const { streams } = scripted([]);
    await streamConnection({ ...streams, close: async () => void closed++ }).close();
    expect(closed).toBe(1);
  });
});
