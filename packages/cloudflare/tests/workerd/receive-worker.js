// The receiving Worker on local workerd, with real D1 and R2 bindings. Its email handler is the
// package's own; fetch is the test's way in to write the directory and read what was kept.
// Local Email Routing refuses an empty envelope sender ("must include URL parameters specifying the
// `from` and `to` addresses"), so /fixture/hand hands that one message to the same handler itself.
import { emailWorker } from "../../src/index.ts";

const worker = emailWorker();
const TABLES = ["deliveries", "addresses", "domains", "mailboxes"];

/** A migration or seed file as its statements, comment lines left out. */
function statements(sql) {
  return sql
    .split("\n")
    .filter((line) => !line.startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

/** Empties the database and the bucket, then runs the SQL given. */
async function reset(env, sql) {
  for (const table of TABLES) await env.MAIL_DB.prepare(`DROP TABLE IF EXISTS ${table}`).run();
  const { objects } = await env.MAIL_BLOBS.list();
  for (const { key } of objects) await env.MAIL_BLOBS.delete(key);
  for (const statement of statements(sql)) await env.MAIL_DB.prepare(statement).run();
}

/** Every delivery's blob and mailbox, and every blob's bytes as binary text. */
async function kept(env) {
  const { results } = await env.MAIL_DB.prepare(
    "SELECT blob, mailbox, via FROM deliveries ORDER BY mailbox, blob",
  ).all();
  const { objects } = await env.MAIL_BLOBS.list();
  const blobs = {};
  for (const { key } of objects) {
    const bytes = new Uint8Array(await (await env.MAIL_BLOBS.get(key)).arrayBuffer());
    blobs[key] = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  }
  return { rows: results, blobs };
}

/** Hands the email handler a message built as Email Routing builds it, and gives its reject reason. */
async function hand(env, from, to, raw) {
  let rejected = null;
  await worker.email(
    {
      from,
      to,
      raw: new Blob([raw]).stream(),
      rawSize: raw.byteLength,
      setReject: (reason) => {
        rejected = reason;
      },
    },
    env,
  );
  return { rejected };
}

export default {
  email: (message, env) => worker.email(message, env),
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/fixture/reset") {
      await reset(env, await request.text());
      return Response.json(true);
    }
    if (pathname === "/fixture/hand") {
      const { searchParams } = new URL(request.url);
      const raw = new Uint8Array(await request.arrayBuffer());
      return Response.json(await hand(env, searchParams.get("from"), searchParams.get("to"), raw));
    }
    if (pathname === "/fixture/kept") return Response.json(await kept(env));
    if (pathname === "/fixture/insert") {
      try {
        await env.MAIL_DB.prepare(await request.text()).run();
        return Response.json({ refused: false });
      } catch (error) {
        return Response.json({ refused: true, why: String(error) });
      }
    }
    return new Response(null, { status: 404 });
  },
};
