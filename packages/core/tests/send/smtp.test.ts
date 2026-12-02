import { describe, expect, test } from "vite-plus/test";
import { stuff, submit, type Connection } from "../../src/send/index.ts";
import { expire, heldDeadline, pending } from "../deadline.ts";
import {
  clientOf,
  golden,
  GOLDENS,
  octets,
  outgoing,
  scriptedConnection,
  SETTINGS,
  type Step,
} from "./script.ts";

const A = "a@example.net";
const B = "b@example.org";

/** A server's turns from the greeting up to an EHLO reply of these lines, then QUIT. */
function ehloSteps(reply: string): Step[] {
  return [
    { server: "220 mx\r\n", client: "EHLO client.example\r\n" },
    { server: reply, client: "QUIT\r\n" },
    { server: "221 bye\r\n" },
  ];
}

/** Lets every settled promise run until `ready`, with no time passing. */
async function until(ready: () => boolean): Promise<void> {
  while (!ready()) await new Promise((resolve) => setImmediate(resolve));
}

describe("submit", () => {
  test.each(GOLDENS.map((g) => [g.name, g] as const))(
    "the session table's row %s, whole and one byte at a time",
    async (_name, g) => {
      for (const bytewise of [false, true]) {
        const { conn, client } = scriptedConnection(g.steps, bytewise);
        expect(await submit(conn, SETTINGS, outgoing(g.to))).toEqual(g.outcomes);
        expect(client()).toBe(clientOf(g.steps));
      }
    },
  );

  test.each([
    "250 mx\r\n",
    "250-mx\r\n250 AUTH LOGIN PLAIN-CLIENTTOKEN\r\n",
    "250-mx\r\n250 AUTH=PLAIN\r\n",
    "250-AUTH.example.com PLAIN greeting\r\n250 SIZE 1\r\n",
  ])("a server not offering AUTH PLAIN gets no credential: %j", async (reply) => {
    const { conn, client } = scriptedConnection(ehloSteps(reply));
    const refusal = {
      kind: "refused",
      stage: "auth",
      code: null,
      text: "server does not offer AUTH PLAIN",
      final: false,
    };
    expect(await submit(conn, SETTINGS, outgoing([A, B]))).toEqual([
      { recipient: A, ...refusal },
      { recipient: B, ...refusal },
    ]);
    expect(client()).not.toContain("AUTH");
  });

  test("AUTH PLAIN is recognised in any case", async () => {
    const steps = [
      { server: "220 mx\r\n", client: "EHLO client.example\r\n" },
      {
        server: "250-mx\r\n250 auth login plain\r\n",
        client: "AUTH PLAIN AHVzZXIAcGFzc3dvcmQ=\r\n",
      },
      { server: "535 no\r\n", client: "QUIT\r\n" },
      { server: "221 bye\r\n" },
    ];
    const { conn, client } = scriptedConnection(steps);
    await submit(conn, SETTINGS, outgoing([A]));
    expect(client()).toBe(clientOf(steps));
  });

  test("the credential is NUL, user, NUL, password as UTF-8, then base64", async () => {
    const { conn, client } = scriptedConnection(golden("auth-refused").steps);
    const login = { user: "user", password: "p€ss" };
    await submit(conn, { ...SETTINGS, login }, outgoing([A]));
    const argument = /AUTH PLAIN (\S+)\r\n/.exec(client())?.[1] ?? "";
    expect(Buffer.from(argument, "base64").toString("utf8")).toBe("\0user\0p€ss");
  });

  test("a login is sent only when its AUTH line fits in 512 octets", async () => {
    // 372 octets of credential are 496 of base64, a line of 509; the next size up is 513.
    const sized = (size: number) => ({ user: "u", password: "p".repeat(size - 3) });
    const fits = scriptedConnection(golden("auth-refused").steps);
    await submit(fits.conn, { ...SETTINGS, login: sized(372) }, outgoing([A]));
    expect(fits.client()).toContain("AUTH PLAIN");

    const over = scriptedConnection(ehloSteps("250-mx\r\n250 AUTH PLAIN\r\n"));
    expect(await submit(over.conn, { ...SETTINGS, login: sized(373) }, outgoing([A]))).toEqual([
      {
        recipient: A,
        kind: "refused",
        stage: "auth",
        code: null,
        text: "credential too long for AUTH PLAIN",
        final: false,
      },
    ]);
    expect(over.client()).not.toContain("AUTH");
  });

  test("a line that is no reply counts as a closed connection", async () => {
    const { conn, client } = scriptedConnection([{ server: "2500 x\r\n" }]);
    expect((await submit(conn, SETTINGS, outgoing([A])))[0]).toMatchObject({
      stage: "greeting",
      code: null,
      text: "connection closed",
    });
    expect(client()).toBe("");
  });

  test("a reply's code is its last line's", async () => {
    const { conn } = scriptedConnection(ehloSteps("250-one\r\n550 two\r\n"));
    expect((await submit(conn, SETTINGS, outgoing([A])))[0]).toMatchObject({
      stage: "ehlo",
      code: 550,
      text: "one\ntwo",
    });
  });

  test.each(["write", "line"] as const)(
    "a %s that throws before the message counts as a closed connection",
    async (bad) => {
      const { conn, client } = scriptedConnection(golden("accepted").steps);
      let mail = false;
      const throwing: Connection = {
        ...conn,
        write: (bytes) => {
          mail = Buffer.from(bytes).toString("latin1").startsWith("MAIL FROM");
          if (mail && bad === "write") throw new Error("write failed");
          return conn.write(bytes);
        },
        line: () => {
          if (mail && bad === "line") throw new Error("line failed");
          return conn.line();
        },
      };
      const outcomes = await submit(throwing, SETTINGS, outgoing([A]));
      expect(outcomes).toEqual([
        {
          recipient: A,
          kind: "refused",
          stage: "mail",
          code: null,
          text: "connection closed",
          final: false,
        },
      ]);
      expect(client()).not.toContain("QUIT");
    },
  );

  test("a server silent at QUIT is waited for no longer than quitWaitMs", async () => {
    const { conn, client } = scriptedConnection(golden("accepted").steps.slice(0, -1));
    const running = submit(
      conn,
      { ...SETTINGS, quitWaitMs: 60_000, deadline: heldDeadline("quit") },
      outgoing([A, B]),
    );
    await until(() => client().endsWith("QUIT\r\n"));
    expect(pending("quit")).toEqual([{ ms: 60_000, reason: "quit wait" }]);
    expire("quit");
    expect(await running).toEqual(golden("accepted").outcomes);
  });

  test("a close that throws does not replace the result", async () => {
    const { conn } = scriptedConnection(golden("accepted").steps);
    const close = async () => {
      throw new Error("close failed");
    };
    expect(await submit({ ...conn, close }, SETTINGS, outgoing([A, B]))).toEqual(
      golden("accepted").outcomes,
    );
  });

  test("a close that never resolves is waited for no longer than quitWaitMs", async () => {
    const { conn } = scriptedConnection(golden("accepted").steps);
    let closing = false;
    const close = () => {
      closing = true;
      return new Promise<void>(() => undefined);
    };
    const running = submit(
      { ...conn, close },
      { ...SETTINGS, quitWaitMs: 60_000, deadline: heldDeadline("close") },
      outgoing([A, B]),
    );
    await until(() => closing);
    expect(pending("close")).toEqual([{ ms: 60_000, reason: "quit wait" }]);
    expire("close");
    expect(await running).toEqual(golden("accepted").outcomes);
  });
});

describe("stuff", () => {
  test.each([
    [".a\r\n", "..a\r\n.\r\n"],
    ["a\r\n.b\r\n", "a\r\n..b\r\n.\r\n"],
    ["a.b\r\n", "a.b\r\n.\r\n"],
    ["a\n.b\r\n", "a\n.b\r\n.\r\n"],
    ["", ".\r\n"],
  ])("%j becomes %j", (input, expected) => {
    expect(Buffer.from(stuff(octets(input))).toString("latin1")).toBe(expected);
  });
});
