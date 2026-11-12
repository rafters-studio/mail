import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describeFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { basicStrategy } from "../src/basic.ts";
import { runEntryCommand } from "../src/generate.ts";
import { binaryText, entrySchema } from "../src/login.ts";
import { feature, owns } from "../../core/tests/feature.ts";

const FR050 = await feature("FR-MAIL-050");

const run = promisify(execFile);
const BIN = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
type Ran = { code: number; stdout: string; stderr: string; cwd: string };
type Logged = Ran & { password: string; entry: unknown; mailbox: string | null };

/** The command as a process in a new empty folder, from the build: run pnpm build first, as CI's Build step does. */
async function command(args: string[]): Promise<Ran> {
  const cwd = mkdtempSync(join(tmpdir(), "entry-"));
  try {
    const { stdout, stderr } = await run(process.execPath, [BIN, ...args], { cwd });
    return { code: 0, stdout, stderr, cwd };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr, cwd };
  }
}

/** The command called in process, so generate.ts counts toward coverage. */
async function direct(args: string[]): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runEntryCommand(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return {
    code,
    stdout: out.map((l) => `${l}\n`).join(""),
    stderr: err.map((l) => `${l}\n`).join(""),
    cwd: "",
  };
}

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario("The command generates a login that works", ({ Given, When, Then }) => {
      let args: string[];
      let runs: Logged[];

      Given("mail-auth-basic-entry with a user and a mailbox", () => {
        args = ["alice", "box-a"];
      });

      When("it runs, twice", async () => {
        runs = [];
        for (const r of [await command(args), await command(args), await direct(args)]) {
          // Each run's entry and password log in through basicStrategy, as the Then checks.
          const password = /^password: (.*)$/m.exec(r.stdout)?.[1] ?? "";
          const parsed = entrySchema.safeParse(
            JSON.parse(/^entry: (.*)$/m.exec(r.stdout)?.[1] ?? "null"),
          );
          const mailbox = parsed.success
            ? await basicStrategy(() => JSON.stringify([parsed.data]))(
                "alice",
                binaryText(password),
                "a",
              )
            : null;
          runs.push({ ...r, password, entry: parsed.success ? parsed.data : null, mailbox });
        }
      });

      Then(
        "it exits 0, the password is 64 lowercase hex characters and appears exactly once across stdout and stderr, the entry passes entrySchema with 100,000 iterations, no file is written in its working directory, that entry and password log in through basicStrategy, and the two runs give different passwords and salts",
        () => {
          const seen: { password: string; salt: string }[] = [];
          for (const r of runs) {
            expect(r.code).toBe(0);
            const { password } = r;
            expect(password).toMatch(/^[0-9a-f]{64}$/);
            expect((r.stdout + r.stderr).split(password)).toHaveLength(2);
            const entry = entrySchema.parse(r.entry);
            expect(entry.iterations).toBe(100_000);
            if (r.cwd !== "") expect(readdirSync(r.cwd)).toEqual([]);
            expect(r.mailbox).toBe("box-a");
            seen.push({ password, salt: entry.salt });
          }
          expect(seen[0]?.password).not.toBe(seen[1]?.password);
          expect(seen[0]?.salt).not.toBe(seen[1]?.salt);
        },
      );
    });

    Scenario("The command says how to use it", ({ Given, When, Then }) => {
      let argLists: string[][];
      let runs: Ran[];

      Given(
        "mail-auth-basic-entry with no arguments, one argument, an empty argument, or three arguments",
        () => {
          argLists = [[], ["alice"], ["alice", ""], ["alice", "box-a", "extra"]];
        },
      );

      When("it runs", async () => {
        runs = [];
        for (const a of argLists) runs.push(await command(a), await direct(a));
      });

      Then(
        "it exits 2, prints usage: mail-auth-basic-entry <user> <mailbox> on stderr and prints nothing on stdout",
        () => {
          for (const r of runs) {
            expect(r.code).toBe(2);
            expect(r.stderr).toBe("usage: mail-auth-basic-entry <user> <mailbox>\n");
            expect(r.stdout).toBe("");
          }
        },
      );
    });
  },
  owns("FR-MAIL-050-c8", "FR-MAIL-050-c9"),
);
