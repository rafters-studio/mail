// The Worker in front of the session objects: a secret that is not set lets nobody in, with a
// namespace that records what reached it.
import { expect, test } from "vite-plus/test";
import { imapWorker, type NamespaceOf, type SessionStub } from "../src/index.ts";

/** A namespace answering 200 from a new object, recording each id it made. */
function sessions() {
  const made: unknown[] = [];
  const ns: NamespaceOf<SessionStub> = {
    idFromName: () => "by-name",
    idFromString: () => "by-string",
    newUniqueId: () => `unique-${made.length + 1}`,
    get: (id) => {
      made.push(id);
      return {
        fetch: async () => new Response(null, { status: 200 }),
        changed: async () => true,
        revoked: async () => 0,
      };
    },
  };
  return { ns, made };
}

const request = (authorization: string) =>
  new Request("https://mail.example/imap", { headers: { authorization, upgrade: "websocket" } });

test("an unset or empty secret authorizes nothing, not even Bearer undefined", async () => {
  const { ns, made } = sessions();
  const { fetch } = imapWorker();
  const unset = { IMAP_SESSION: ns };
  const empty = { IMAP_SESSION: ns, BRIDGE_SECRET: "" };
  expect((await fetch(request("Bearer undefined"), unset)).status).toBe(401);
  expect((await fetch(request("Bearer undefined"), empty)).status).toBe(401);
  expect((await fetch(request("Bearer "), empty)).status).toBe(401);
  expect(made).toEqual([]);
});
