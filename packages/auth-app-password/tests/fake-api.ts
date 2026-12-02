// A verify call over keys in memory, with a count of its calls; the contract's strategy and the unit tests build on it.
import type { Permissions, VerifyApi } from "../src/app-password.ts";

export type Key = {
  id: string;
  email: string;
  password: string;
  permissions: Permissions;
  revoked?: boolean;
};

/** The refusal better-auth throws, by its code. */
export class Refused extends Error {
  readonly code = "INVALID_APP_PASSWORD";
}

const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** A verify call that refuses what platform-kit refuses, and counts every call. */
export function fakeApi(keys: Key[]): VerifyApi & { calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    async verifyAppPassword({ body }) {
      calls += 1;
      const key = keys.find(
        (k) => k.email === body.email && k.password === body.password && k.revoked !== true,
      );
      if (key === undefined || !EMAIL.test(body.email)) throw new Refused("Invalid app password");
      return {
        user: { id: `user-${key.email}`, email: key.email },
        key: { id: key.id, permissions: key.permissions },
      };
    },
  };
}
