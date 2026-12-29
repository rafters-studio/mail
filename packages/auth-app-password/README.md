# @rafters/mail-auth-app-password

App-password login for `@rafters/mail`. `appPasswordLogin(api, host, permission)` calls better-auth's server-only verify endpoint and returns the account's id as the mailbox. The package holds no credential and takes the verify call as its one port.

```ts
import { appPasswordLogin } from "@rafters/mail-auth-app-password";

const imapLogin = appPasswordLogin(verifyApi, host, { imap: ["connect"] });
const submitLogin = appPasswordLogin(verifyApi, host, { smtp: ["send"] });
```

Make one login per protocol; each needs the permission its protocol names. A wrong password, an unknown address and a key without the permission all give null. A verify call that throws anything but `INVALID_APP_PASSWORD` makes the login reject.

A person logs in with their address, but their mailbox is named by the account's id. The name goes on everything stored for them and into log lines, so it must say nothing about them. The directory's rows for that person's addresses must name the same id, or their mail goes to a mailbox they cannot open.
