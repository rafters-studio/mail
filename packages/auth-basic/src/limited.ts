// The limit around any strategy (research 01a1a4c4): "Without refund a correct password is refused after 10 attempts in 5 minutes."
import type { Login } from "./login.ts";

/** One limiter per client address; `take` is one synchronous transaction, which holds the race. */
export type LimiterPort = { take(): Promise<boolean>; refund(): Promise<void> };

/** Takes a slot first, so a refused attempt never hashes; a correct password or a failed store gives it back. */
export function limited(limiterFor: (address: string) => LimiterPort, login: Login): Login {
  return async (user, password, address) => {
    const limiter = limiterFor(address);
    if (!(await limiter.take())) return null;
    let account: string | null;
    try {
      account = await login(user, password, address);
    } catch (error) {
      // A store that failed judged no password, so the attempt is not a guess.
      await limiter.refund();
      throw error;
    }
    if (account !== null) await limiter.refund();
    return account;
  };
}
