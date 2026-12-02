import { describe, expect, it } from "vite-plus/test";
import { appPasswordLogin, type MailboxOf, type VerifyApi } from "../src/app-password.ts";
import { fakeApi, type Key, Refused } from "./fake-api.ts";

const READ = { imap: ["connect"] };
const SEND = { smtp: ["send"] };
const key = (over: Partial<Key> = {}): Key => ({
  id: "key-1",
  email: "alice@example.test",
  password: "s3cret",
  permissions: { ...READ, ...SEND },
  ...over,
});
const boxes: MailboxOf = async ({ email }) => (email === "alice@example.test" ? "box-a" : null);

describe("appPasswordLogin", () => {
  it("gives the account's mailbox for a key that holds the permission", async () => {
    const login = appPasswordLogin(fakeApi([key()]), "mail.test", boxes, READ);
    expect(await login("alice@example.test", "s3cret", "a")).toBe("box-a");
  });

  it("folds the case of the user and sends the host over https", async () => {
    const seen: unknown[] = [];
    const api: VerifyApi = {
      async verifyAppPassword(input) {
        seen.push(input);
        return {
          user: { id: "u", email: "alice@example.test" },
          key: { id: "k", permissions: READ },
        };
      },
    };
    await appPasswordLogin(api, "mail.test", boxes, READ)("Alice@Example.test", "pw", "a");
    expect(seen).toEqual([
      {
        body: { email: "alice@example.test", password: "pw" },
        headers: { host: "mail.test", "x-forwarded-proto": "https" },
      },
    ]);
  });

  it("gives null for a key that lacks the permission, after one verify call", async () => {
    const api = fakeApi([key({ permissions: READ })]);
    const send = appPasswordLogin(api, "mail.test", boxes, SEND);
    expect(await send("alice@example.test", "s3cret", "a")).toBeNull();
    expect(api.calls()).toBe(1);
  });

  it("gives null for a key that holds only some of the actions needed", async () => {
    const api = fakeApi([key({ permissions: { imap: ["connect"] } })]);
    const both = appPasswordLogin(api, "mail.test", boxes, { imap: ["connect", "idle"] });
    expect(await both("alice@example.test", "s3cret", "a")).toBeNull();
  });

  it("gives null for a refusal, by its code or its body's code", async () => {
    const byBody: VerifyApi = {
      async verifyAppPassword() {
        throw Object.assign(new Error("refused"), { body: { code: "INVALID_APP_PASSWORD" } });
      },
    };
    expect(await appPasswordLogin(byBody, "h", boxes, READ)("a@b.c", "p", "a")).toBeNull();
    const api = fakeApi([key()]);
    expect(
      await appPasswordLogin(api, "h", boxes, READ)("alice@example.test", "no", "a"),
    ).toBeNull();
  });

  it("gives null when the account has no mailbox", async () => {
    const login = appPasswordLogin(fakeApi([key({ email: "zed@example.test" })]), "h", boxes, READ);
    expect(await login("zed@example.test", "s3cret", "a")).toBeNull();
  });

  it("rejects for a throw that is not a refusal, whatever it is", async () => {
    const failing = (error: unknown): VerifyApi => ({
      async verifyAppPassword() {
        throw error;
      },
    });
    const down = new Error("auth down");
    await expect(appPasswordLogin(failing(down), "h", boxes, READ)("u", "p", "a")).rejects.toBe(
      down,
    );
    for (const odd of [
      "text",
      null,
      { code: "OTHER" },
      { body: "x" },
      { body: null },
      { body: {} },
    ]) {
      await expect(appPasswordLogin(failing(odd), "h", boxes, READ)("u", "p", "a")).rejects.toBe(
        odd,
      );
    }
  });

  it("rejects when the directory fails, and never carries the password", async () => {
    const broken: MailboxOf = async () => {
      throw new Error("directory down");
    };
    const login = appPasswordLogin(fakeApi([key()]), "h", broken, READ);
    const error = await login("alice@example.test", "s3cret", "a").catch((e: unknown) => e);
    expect(error).toEqual(new Error("directory down"));
    expect(String(error)).not.toContain("s3cret");
    expect(new Refused("Invalid app password").code).toBe("INVALID_APP_PASSWORD");
  });
});
