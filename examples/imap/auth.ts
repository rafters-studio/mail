// The example's better-auth, built from platform-auth's options (research 01a1adec). The Worker and
// add-login.ts both read it, so it imports nothing from `cloudflare:`, which Node cannot load.
import { authOptions, type AuthEnv } from "@rafters/platform-auth/server";
import brand from "./brand.json" with { type: "json" };

export const HOST = brand.rootDomain;
export type ExampleEnv = { AUTH_DB: AuthEnv["DB"]; BETTER_AUTH_SECRET: string };
export const exampleOptions = (env: ExampleEnv) =>
  authOptions(brand, {
    DB: env.AUTH_DB,
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    SENDER: { send: () => Promise.reject(new Error("the example sends no codes")) },
  });
