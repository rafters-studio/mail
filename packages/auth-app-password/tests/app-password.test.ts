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

  it("gives null for a key that lacks the permission, after one verify call", async () => {
    const api = fakeApi([key({ permissions: READ })]);
    const send = appPasswordLogin(api, "mail.test", SEND);
    expect(await send("alice@example.test", "s3cret")).toBeNull();
    expect(api.calls()).toBe(1);
  });

  it("gives null for a key that holds only some of the actions needed", async () => {
    const api = fakeApi([key({ permissions: READ })]);
    for (const needed of [{ imap: ["connect", "idle"] }, { ...READ, ...SEND }]) {
      const login = appPasswordLogin(api, "mail.test", needed);
      expect(await login("alice@example.test", "s3cret")).toBeNull();
    }
  });

  it("gives null for a refusal, by its code or its body's code", async () => {
    const byBody: VerifyApi = {
      async verifyAppPassword() {
        throw Object.assign(new Error("refused"), { body: { code: "INVALID_APP_PASSWORD" } });
      },
    };
    expect(await appPasswordLogin(byBody, "h", READ)("a@b.c", "p")).toBeNull();
    const api = fakeApi([key()]);
    expect(await appPasswordLogin(api, "h", READ)("alice@example.test", "no")).toBeNull();
  });
});
