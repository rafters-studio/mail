---
"@rafters/mail": minor
"@rafters/mail-cloudflare": minor
"@rafters/mail-resend": minor
"@rafters/mail-react-email": minor
---

BREAKING: 0.2.0 replaces 0.1.0 and keeps none of its API. `@rafters/mail` has no root export any more: import from its subpaths, such as `@rafters/mail/message`. No data carries over. Six packages stop at 0.1.0:

- `@rafters/mail-drizzle`: the tables are SQL migrations in `@rafters/mail-cloudflare`, used through D1 with no ORM.
- `@rafters/mail-imap`: now `@rafters/mail/imap`.
- `@rafters/mail-imap-cloudflare`: now `imapObjects` and `imapWorker` in `@rafters/mail-cloudflare`.
- `@rafters/mail-imap-server`: nothing here runs IMAP on Node. A mail app reaches the Worker through the bridge.
- `@rafters/better-auth-resend`: nothing here plugs into better-auth's emailed codes. Render `OtpEmail` with `@rafters/mail-react-email`, write it with `@rafters/mail/message` and send it with `@rafters/mail/send`.
- `@rafters/mail-workers-ai`: nothing here classifies mail.

Inbox threads, folders, labels, notes, assignments and newsletters, which 0.1.0 had, are gone as well, and nothing here does them.
