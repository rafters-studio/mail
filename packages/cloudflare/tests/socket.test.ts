import { describe, expect, test } from "vite-plus/test";
import { type Connect, socketConnection } from "../src/index.ts";

const ADDRESS = { hostname: "smtp.resend.com", port: 465 };

/** A Connect whose socket loops what is written back to its reader, recording how it was asked. */
function fake(opened: Promise<unknown>) {
  const asked: unknown[] = [];
  let closed = 0;
  const connect: Connect = (address, options) => {
    asked.push([address, options]);
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    return { readable, writable, opened, close: async () => void closed++ };
  };
  return { connect, asked, closed: () => closed };
}

describe("socketConnection", () => {
  test("a socket is opened with TLS on, and read as lines", async () => {
    const { connect, asked, closed } = fake(Promise.resolve());
    const conn = await socketConnection(connect, ADDRESS);
    const line = conn.line();
    await conn.write(new TextEncoder().encode("220 ready\r\n"));
    expect(await line).toBe("220 ready");
    await conn.close();
    expect(closed()).toBe(1);
    expect(asked).toEqual([[ADDRESS, { secureTransport: "on", allowHalfOpen: false }]]);
  });

  test("a socket that fails to open rejects", async () => {
    const { connect } = fake(Promise.reject(new Error("no")));
    await expect(socketConnection(connect, ADDRESS)).rejects.toThrow("no");
  });

  test("a socket that never opens rejects once timeoutMs has passed", async () => {
    const { connect } = fake(new Promise(() => {}));
    await expect(socketConnection(connect, ADDRESS, { timeoutMs: 5 })).rejects.toThrow(
      "socket not open within 5 ms",
    );
  });
});
