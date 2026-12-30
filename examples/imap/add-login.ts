// Makes an account, its address and its app password, and prints the password once. Run it here, after
// both databases' migrations are applied. Every argument goes to `wrangler d1 execute`:
//   LOGIN_ADDRESS=person@gitpress.app node add-login.ts --local --persist-to <dir>   a local state
//   LOGIN_ADDRESS=person@gitpress.app node add-login.ts --remote                    the deployed databases
// The password reads and sends. For one that only reads, set LOGIN_MAY=imap as well.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { z } from "zod";
import { exampleOptions, HOST } from "./auth.ts";

const { LOGIN_ADDRESS = "", LOGIN_MAY = "imap,smtp" } = process.env;
const address = LOGIN_ADDRESS.trim().toLowerCase();
// The login checks an address this way, so one it would refuse is refused here.
if (!z.email().safeParse(address).success) throw new Error("Set LOGIN_ADDRESS to an email address");
const [local, domain] = address.split("@");
const may = LOGIN_MAY.split(",");
if (!may.every((value) => value === "imap" || value === "smtp"))
  throw new Error("Set LOGIN_MAY to imap, smtp or imap,smtp");

// better-auth writes the account and hashes the password, in a database that lives as long as this process.
const db = new DatabaseSync(":memory:");
const schema = new URL("./auth-migrations/", import.meta.url);
for (const file of readdirSync(schema).sort()) db.exec(readFileSync(new URL(file, schema), "utf8"));
// createApiKey takes permissions only from a call with no headers, so the base URL is fixed here.
const auth = betterAuth({
  ...exampleOptions({ AUTH_DB: undefined as never, BETTER_AUTH_SECRET: crypto.randomUUID() }),
  baseURL: `https://${HOST}`,
  database: db,
});
const { internalAdapter } = await auth.$context;
const user = await internalAdapter.createUser(
  { email: address, name: address, emailVerified: true },
  { method: "admin" },
);
const api = auth.api as unknown as {
  createApiKey(input: {
    body: { name: string; userId: string; permissions: Record<string, string[]> };
  }): Promise<{ key: string }>;
};
const permissions = {
  ...(may.includes("imap") ? { imap: ["connect"] } : {}),
  ...(may.includes("smtp") ? { smtp: ["send"] } : {}),
};
const { key } = await api.createApiKey({
  body: { name: "mail app", userId: user.id, permissions },
});

const quoted = (value: unknown) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${String(value).replaceAll("'", "''")}'`;
const rows = (table: string) =>
  db
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((row) => {
      const columns = Object.keys(row).map((column) => `"${column}"`);
      const values = Object.values(row).map(quoted);
      return `INSERT INTO "${table}" (${columns.join(", ")}) VALUES (${values.join(", ")});`;
    });
const id = quoted(user.id);
// The directory first: it refuses an address it already has, and then no account is left without one.
const statements = {
  MAIL_DB: [
    `INSERT INTO mailboxes (id) VALUES (${id}), (${quoted(`${user.id}/Sent`)});`,
    `INSERT OR IGNORE INTO domains (name, postmaster) VALUES (${quoted(domain)}, ${id});`,
    `INSERT INTO addresses (local, domain, mailbox) VALUES (${quoted(local)}, ${quoted(domain)}, ${id});`,
  ],
  AUTH_DB: [...rows("user"), ...rows("apikey")],
};
const wrangler = fileURLToPath(new URL("./node_modules/.bin/wrangler", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "add-login-"));
try {
  for (const [binding, sql] of Object.entries(statements)) {
    const file = join(folder, `${binding}.sql`);
    writeFileSync(file, `${sql.join("\n")}\n`);
    const args = ["d1", "execute", binding, "--yes", "--file", file, ...process.argv.slice(2)];
    execFileSync(wrangler, args, { stdio: ["ignore", "ignore", "inherit"] });
  }
} finally {
  rmSync(folder, { recursive: true });
}
console.log(JSON.stringify({ address, mailbox: user.id, password: key, permissions }));
