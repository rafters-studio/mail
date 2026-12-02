// The sending Worker on local workerd, with the send log on a real D1 binding and a real queue.
// Its webhook and queue handlers are the package's own, wired as examples/sending wires them; the
// other routes are the test's way in. The binding and the socket are other scenarios' to show, so
// the transport here answers each recipient as the test says.
import { createSender } from "@rafters/mail/send";
import { fromResend, verifyWebhook } from "../../../resend/src/index.ts";
import { d1History, d1Sends, sendingWorker } from "../../src/index.ts";

const heard = sendingWorker({
  resend: async (request, env) => {
    const id = request.headers.get("svix-id");
    const body = await request.text();
    const authentic = await verifyWebhook({
      secret: env.RESEND_WEBHOOK_SECRET,
      id,
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
      body,
      now: new Date(),
    });
    return authentic && id !== null ? fromResend(id, JSON.parse(body)) : null;
  },
});

const TABLES = ["sends", "send_events", "fixture_heard"];
const HEARD = "CREATE TABLE fixture_heard (n INTEGER NOT NULL)";

/** A migration file as its statements, comment lines left out. */
function statements(sql) {
  return sql
    .split("\n")
    .filter((line) => !line.startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

/** A transport answering each recipient as `answers` says, and keeping who it was handed. */
function fixtureTransport(answers, handed) {
  const outcome = (recipient) => {
    if (answers[recipient] === "unknown") return { recipient, kind: "unknown", detail: "lost" };
    return { recipient, kind: "accepted", providerId: `cf-${recipient}`, text: null };
  };
  return {
    name: "cloudflare",
    send: async ({ envelope }) => {
      handed.push(...envelope.to);
      return envelope.to.map(outcome);
    },
  };
}

/** Sends the written message the test posts, and gives the Sent and who the transport was handed. */
async function send(env, { written, answers }) {
  const handed = [];
  const sender = createSender({
    transport: fixtureTransport(answers, handed),
    sends: d1Sends(env.MAIL_DB),
  });
  const bytes = Uint8Array.from(written.bytes, (c) => c.charCodeAt(0));
  return { sent: await sender({ ...written, bytes }), handed };
}

export default {
  async queue(batch, env) {
    await heard.queue(batch, env);
    await env.MAIL_DB.prepare("INSERT INTO fixture_heard (n) VALUES (?)")
      .bind(batch.messages.length)
      .run();
  },
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/fixture/reset") {
      for (const table of TABLES) await env.MAIL_DB.prepare(`DROP TABLE IF EXISTS ${table}`).run();
      for (const statement of [...statements(await request.text()), HEARD]) {
        await env.MAIL_DB.prepare(statement).run();
      }
      return Response.json(true);
    }
    if (pathname === "/fixture/send") return Response.json(await send(env, await request.json()));
    if (pathname === "/fixture/enqueue") {
      await env.EVENTS.send(await request.json());
      return Response.json(true);
    }
    if (pathname === "/fixture/heard") {
      const row = await env.MAIL_DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM fixture_heard")
        .bind()
        .first();
      return Response.json(row.n);
    }
    if (pathname === "/fixture/run") {
      const { sql, values } = await request.json();
      await env.MAIL_DB.prepare(sql)
        .bind(...values)
        .run();
      return Response.json(true);
    }
    if (pathname === "/fixture/history") {
      return Response.json(await d1History(env.MAIL_DB)(searchParams.get("id")));
    }
    return heard.fetch(request, env);
  },
};
