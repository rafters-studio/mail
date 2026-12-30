import { describe, expect, it } from "vite-plus/test";
import { appPasswordLogin, type VerifyApi } from "../src/app-password.ts";
import { fakeApi, type Key } from "./fake-api.ts";

const READ = { imap: ["connect"] };
const SEND = { smtp: ["send"] };
const ACCOUNT = "01890a5d-ac96-774b-bcce-b302099a8057";
const key = (over: Partial<Key> = {}): Key => ({
  id: "key-1",
  account: ACCOUNT,
  email: "alice@example.test",
  password: "s3cret",
  permissions: { ...READ, ...SEND },
  ...over,
});

describe("appPasswordLogin", () => {
  it("gives the account's id as the mailbox for a key that holds the permission", async () => {
    const login = appPasswordLogin(fakeApi([key()]), "mail.test", READ);
    expect(await login("alice@example.test", "s3cret")).toBe(ACCOUNT);
  });

  it("folds the case of the user and sends the host over https", async () => {
    const seen: unknown[] = [];
    const api: VerifyApi = {
      async verifyAppPassword(input) {
        seen.push(input);
        return {
          user: { id: "u" },
          key: { id: "k", permissions: READ },
        };
      },
    };
    await appPasswordLogin(api, "mail.test", READ)("Alice@Example.test", "pw");
    expect(seen).toEqual([
      {
        body: { email: "alice@example.test", password: "pw" },
        headers: { host: "mail.test", "x-forwarded-proto": "https" },
      },
    ]);
  });

  it("gives null for a key that lacks the permission, after one verify call", async () => {
    const api = fakeApi([key({ permissions: READ })]);
    const send = appPasswordLogin(api, "mail.test", SEND);
    expect(await send("alice@example.test", "s3cret")).toBeNull();
    expect(api.calls()).toBe(1);
  });

  it("gives null for a key that holds only some of the actions needed", async () => {
    const api = fakeApi([key({ permissions: { imap: ["connect"] } })]);
    const both = appPasswordLogin(api, "mail.test", { imap: ["connect", "idle"] });
    expect(await both("alice@example.test", "s3cret")).toBeNull();
  });

  it("gives null for a refusal, by its code or its body's code", async () => {
    for (const code of ["INVALID_APP_PASSWORD", "VALIDATION_ERROR"]) {
      const byBody: VerifyApi = {
        async verifyAppPassword() {
          throw Object.assign(new Error("refused"), { body: { code } });
        },
      };
      expect(await appPasswordLogin(byBody, "h", READ)("a@b.c", "p")).toBeNull();
    }
    const api = fakeApi([key()]);
    expect(await appPasswordLogin(api, "h", READ)("alice@example.test", "no")).toBeNull();
  });

  it("rejects for a throw that is not a refusal, whatever it is", async () => {
    const failing = (error: unknown): VerifyApi => ({
      async verifyAppPassword() {
        throw error;
      },
    });
    const down = new Error("auth down");
    await expect(appPasswordLogin(failing(down), "h", READ)("u", "p")).rejects.toBe(down);
    for (const odd of [
      "text",
      null,
      { code: "OTHER" },
      { body: "x" },
      { body: null },
      { body: {} },
    ]) {
      await expect(appPasswordLogin(failing(odd), "h", READ)("u", "p")).rejects.toBe(odd);
    }
  });
});
