---
"@rafters/mail-auth-app-password": patch
---

`examples/imap` lets a person in with an app password, to read over IMAP and to send. better-auth runs in the same Worker, built from `@rafters/platform-auth`. Its tables live in a D1 database of their own, `AUTH_DB`, and it needs the secret `BETTER_AUTH_SECRET`. `add-login.ts` makes an account, its address and its password, and prints the password once.
