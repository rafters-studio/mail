// The migrations on node:sqlite as a D1Like, the way the ports meet D1 (FR-MAIL-017, FR-MAIL-031).
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { D1Like } from "../src/index.ts";

const migration = (name: string) =>
  readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8");

/** A fresh database with one migration applied, foreign keys on as D1 has them, and the D1Like over it. */
function database(name: string) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(migration(name));
  const d1: D1Like = {
    prepare: (sql) => ({
      bind: (...values) => ({
        first: async () => {
          const row = db.prepare(sql).get(...values);
          return row === undefined ? null : { ...row };
        },
        run: async () => db.prepare(sql).run(...values),
        all: async () => ({
          results: db
            .prepare(sql)
            .all(...values)
            .map((row) => ({ ...row })),
        }),
      }),
    }),
  };
  const rows = (table: string) =>
    db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => ({ ...row }));
  return { db, d1, rows };
}

/** The sending tables. */
export const sendingDb = () => database("0002_sending");

/** Form 01a19d25, The way out of a held row: the statement an operator runs. */
export const RELEASE = `UPDATE sends SET state = 'refused', final = 0, stage = 'provider', code = NULL,
  text = 'released by hand', updated_at = ?
WHERE message_id = ? AND recipient = ?`;

// The seed directory of reference 01a19a9e.
const SEED = `
INSERT INTO mailboxes (id) VALUES ('mbx-sean'), ('mbx-ops'), ('mbx-lists'), ('mbx-support');
INSERT INTO domains (name, postmaster, catch_all, masking) VALUES
  ('rafters.studio', 'mbx-ops', NULL, 1),
  ('xn--exempl-gva.fr', 'mbx-ops', 'mbx-sean', 0);
INSERT INTO addresses (local, domain, mailbox, enabled, mask_shown, mask_label, mask_created_at) VALUES
  ('sean', 'rafters.studio', 'mbx-sean', 1, NULL, NULL, NULL),
  ('silvius', 'rafters.studio', 'mbx-sean', 1, NULL, NULL, NULL),
  ('sean+lists', 'rafters.studio', 'mbx-lists', 1, NULL, NULL, NULL),
  ('support', 'rafters.studio', 'mbx-support', 1, NULL, NULL, NULL),
  ('quietotter4821', 'rafters.studio', 'mbx-sean', 0, 'quiet.otter.4821', 'bike shop', '2026-03-01T09:00:00.000Z');
`;

/** The receiving tables, empty. */
export const receivingTables = () => database("0001_receiving");

/** A mailbox namespace that records each ping by the name it was reached by, throwing when told to. */
function mailboxes(fail = false) {
  const pinged: unknown[] = [];
  const ns = {
    idFromName: (name: string) => name,
    idFromString: () => "by-string",
    newUniqueId: () => "unique",
    get: (id: unknown) => ({
      ping: async () => {
        pinged.push(id);
        if (fail) throw new Error("no answer");
      },
    }),
  };
  return { ns, pinged };
}

/** The receiving tables with the seed directory, a Map as the bucket, and mailbox namespaces to bind. */
export function receivingDb() {
  const world = receivingTables();
  world.db.exec(SEED);
  const blobs = new Map<string, Uint8Array>();
  const env = {
    MAIL_DB: world.d1,
    BLOB_SECRET: "secret",
    MAIL_BLOBS: {
      put: async (key: string, bytes: Uint8Array) => blobs.set(key, bytes),
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) blobs.delete(key);
      },
    },
  };
  return { ...world, blobs, env, mailboxes };
}
