// A login limit per client address (research 01a1a4c4): "take is one synchronous transaction, which holds the race".
import { z } from "zod";
import type { DurableObjectStateLike } from "./imap-objects.ts";

/** What the runtime and a login call on a limiter. */
type LimiterObject = {
  take(): Promise<boolean>;
  refund(): Promise<void>;
  alarm(): Promise<void>;
};

const LIMIT = 10;
const WINDOW_MS = 300_000;
const usedSchema = z.object({ used: z.number() });

/**
 * Research 01a1a4c4: a fixed window of 10 attempts in 5 minutes, built on the Worker's own base class,
 * so no package imports `cloudflare:workers`. The window's alarm leaves nothing behind for the address.
 */
export function limiterObject<C extends DurableObjectStateLike, E>(
  Base: abstract new (ctx: C, env: E) => object,
  options: { now?: () => number } = {},
): new (ctx: C, env: E) => LimiterObject {
  /** Research 01a1ae1d: the clock the window's alarm is set from, so a test moves the window and never waits for it. */
  const now = options.now ?? (() => Date.now());
  return class LoginLimiterObject extends Base implements LimiterObject {
    readonly #ctx: C;

    constructor(ctx: C, env: E) {
      super(ctx, env);
      this.#ctx = ctx;
    }

    /** Research 01a1a4c4: one transaction, so concurrent calls cannot interleave. */
    async take(): Promise<boolean> {
      const { storage } = this.#ctx;
      const allowed = storage.transactionSync(() => {
        storage.sql.exec(
          "CREATE TABLE IF NOT EXISTS hits (one INTEGER PRIMARY KEY CHECK (one = 1), used INTEGER NOT NULL)",
        );
        storage.sql.exec("INSERT INTO hits (one, used) VALUES (1, 0) ON CONFLICT (one) DO NOTHING");
        const [row] = storage.sql.exec("SELECT used FROM hits");
        if (usedSchema.parse(row).used >= LIMIT) return false;
        storage.sql.exec("UPDATE hits SET used = used + 1");
        return true;
      });
      if ((await storage.getAlarm()) === null) await storage.setAlarm(now() + WINDOW_MS);
      return allowed;
    }

    /** A refund after the window ended finds no table and changes nothing, so a correct password still logs in. */
    async refund(): Promise<void> {
      const { sql } = this.#ctx.storage;
      const [made] = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hits'");
      if (made !== undefined) sql.exec("UPDATE hits SET used = MAX(used - 1, 0)");
    }

    /** The window ended. */
    async alarm(): Promise<void> {
      await this.#ctx.storage.deleteAll();
    }
  };
}
