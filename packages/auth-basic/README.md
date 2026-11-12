# @rafters/mail-auth-basic

A password list in a platform secret, a login contract suite any strategy can run, and a limiter that wraps any strategy, for `@rafters/mail`.

## Wiring

```ts
import { DurableObject, env } from "cloudflare:workers";
import { imapObjects, imapWorker, limiterObject } from "@rafters/mail-cloudflare";
import { basicStrategy } from "@rafters/mail-auth-basic";
import { limited } from "@rafters/mail-auth-basic/limited";

export const LoginLimiter = limiterObject(DurableObject);
const limiterFor = (address: string) =>
  env.LOGIN_LIMITER.get(env.LOGIN_LIMITER.idFromName(address));
const basic = basicStrategy(() => env.MAIL_LOGINS);
export const { ImapSession, ImapMailbox } = imapObjects(DurableObject, limited(limiterFor, basic));
export default imapWorker();
```

In `wrangler.jsonc`, bind the limiter and give it a SQLite migration:

```jsonc
{
  "durable_objects": {
    "bindings": [{ "name": "LOGIN_LIMITER", "class_name": "LoginLimiter" }],
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["LoginLimiter"] }],
}
```

`imapObjects` gives `login` no env, which is why a strategy reads `env` from `cloudflare:workers`. The package itself imports nothing from `cloudflare:*`: `basicStrategy` takes a function that returns the list.

## Making an entry

```sh
pnpm exec mail-auth-basic-entry <user> <mailbox>
```

The command prints the password once and prints the entry. Passwords are generated, never chosen: PBKDF2 at 100,000 iterations, which is what WebCrypto offers at the edge, cannot protect a weak one.

Several entries may name one mailbox, so each app gets its own password.

## The list

The list goes in a secret:

```sh
wrangler secret put MAIL_LOGINS
```

Its value is a JSON array of entries, each `{ user, mailbox, salt, iterations, hash }`.

Changing a password means changing the secret and redeploying. Basic has no revocation event. Locally, writing `.dev.vars` did nothing, a reload closed sockets without BYE while the old password still worked 5 of 5, and only a restart refused it (n=1). Deployed secret rotation was not measured. To close open sessions, see [docs/revocation.md](https://github.com/rafters-studio/mail/blob/main/docs/revocation.md).

A plain variable's 5 KB limit fits about 27 entries, at 184 bytes each. Cloudflare's docs name no separate secret size.

A list that is not JSON makes every login reject, and the session closes rather than answering NO.

## The limit

The limit is 10 attempts per client address in a fixed 5-minute window, and a correct password gives its slot back, so a mail app that reconnects often is not refused. Wrong guesses still fill the window: once 10 are spent, a correct password from that address is refused until the window ends.

`string | null` cannot say refused, so a limiter refusal looks like a wrong password to the client and counts toward the three failures that close a session.

## Other strategies

Other strategies can run the suite: `runContract` from `@rafters/mail-auth-basic/contract`. It asks a strategy for two things:

- `make(seeds, raw)`: a login built from the seeds, each a user, a mailbox and the password, as binary text, that opens it, and from `raw`, users whose stored row is not valid, with basic's form of that row as `value`.
- `count(work)`: what the strategy did while `work` ran, in the strategy's own unit, so an unknown user can be shown to do the work of a wrong password. Basic's counter is `countHashes`.

`runContract` gives one result per clause, each with `ok`, `work` and, when it fails, `detail`.

## Not measured

Deployed hash and wake timing, the deployed iteration cap, and plan CPU limits were not measured. Hashing used 5.8-7.3 ms of CPU locally against a documented 10 ms on the Free plan. 256 ms end to end was measured earlier on deployed Cloudflare.
