# @rafters/mail-auth-app-password

App-password login for `@rafters/mail`. `appPasswordLogin(api, host, permission)` calls better-auth's server-only verify endpoint and returns the verified user's email as the mailbox. The package holds no credential and takes the verify call as its one port.

```ts
import { appPasswordLogin } from "@rafters/mail-auth-app-password";

const imapLogin = appPasswordLogin(verifyApi, host, { imap: ["connect"] });
const submitLogin = appPasswordLogin(verifyApi, host, { smtp: ["send"] });
```

Make one login per protocol; each needs the permission its protocol names. A wrong password, an unknown address and a key without the permission all give null. A verify call that throws anything but `INVALID_APP_PASSWORD` makes the login reject.
