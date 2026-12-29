// @criterion-1 Scenario: A login with a token is refused
import { expect, test } from "vite-plus/test";
import { refuseLogin, type OAuthLogin } from "../src/index.ts";

test("@criterion-1 a login with a user and a bearer token is refused, and the token is not read", async () => {
  let reads = 0;
  const token = {
    toString() {
      reads += 1;
      return "secret";
    },
  } as unknown as string;
  const login: OAuthLogin = refuseLogin;
  await expect(login("sean@example.com", token)).resolves.toBeNull();
  expect(reads).toBe(0);
});
