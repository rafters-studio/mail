import { describe, expect, it } from "vite-plus/test";
import { runEntryCommand } from "../src/generate.ts";
import { binaryText, check, entrySchema } from "../src/login.ts";

/** The command run in process, with the lines it printed. */
async function run(args: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runEntryCommand(
    args,
    (line) => out.push(line),
    (line) => err.push(line),
  );
  return { code, out, err };
}

describe("runEntryCommand", () => {
  it.each([[[]], [["alice"]], [["alice", ""]], [["alice", "box-a", "extra"]]])(
    "gives 2 and the usage line for %j",
    async (args) => {
      expect(await run(args)).toEqual({
        code: 2,
        out: [],
        err: ["usage: mail-auth-basic-entry <user> <mailbox>"],
      });
    },
  );

  it("prints a 64-character hex password once and the entry that checks it", async () => {
    const { code, out, err } = await run(["alice", "box-a"]);
    expect(code).toBe(0);
    const password = /^password: ([0-9a-f]{64})$/.exec(out[0] ?? "")?.[1] ?? "";
    expect([...out, ...err].join("\n").split(password)).toHaveLength(2);
    const entry = entrySchema.parse(JSON.parse((out[1] ?? "").replace(/^entry: /, "")));
    expect(entry).toMatchObject({ user: "alice", mailbox: "box-a", iterations: 100_000 });
    expect(await check(entry, binaryText(password))).toBe("box-a");
  });
});
