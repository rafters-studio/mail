# @rafters/mail-auth-app-password

App-password login for `@rafters/mail`, a login contract suite any strategy can run, and a limiter that wraps any login. The package holds no credential: it takes better-auth's verify call and mail's directory as ports.

## Wiring

```ts
import { DurableObject, env } from "cloudflare:workers";
import { imapObjects, imapWorker, limiterObject, submitObject } from "@rafters/mail-cloudflare";
import { appPasswordLogin } from "@rafters/mail-auth-app-password";
import { limited } from "@rafters/mail-auth-app-password/limited";

export const LoginLimiter = limiterObject(DurableObject);
const limiterFor = (address: string) =>
  env.LOGIN_LIMITER.get(env.LOGIN_LIMITER.idFromName(address));
const imapLogin = appPasswordLogin(verifyApi, host, mailboxOf, { imap: ["connect"] });
const submitLogin = appPasswordLogin(verifyApi, host, mailboxOf, { smtp: ["send"] });
export const { ImapSession, ImapMailbox } = imapObjects(
  DurableObject,
  limited(limiterFor, imapLogin),
);
```

Make one login per protocol; each needs the permission its protocol names. A wrong password, an unknown address, a key without the permission and an account with no mailbox all give null after one verify call. A verify call that throws anything but `INVALID_APP_PASSWORD` makes the login reject.

## The limit

10 attempts per client address in a fixed 5-minute window; a correct password gives its slot back.

## Other strategies

`runContract` from `@rafters/mail-auth-app-password/contract` runs the contract on any strategy. It takes `make(seeds)`, a login built from seeds (an email, a mailbox and a password), and `count(work)`, what the strategy did while `work` ran, in the strategy's own unit.
