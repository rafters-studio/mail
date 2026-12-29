---
"@rafters/mail-resend": minor
---

Sending through Resend: `resendLogin(apiKey)` is the `login` that `smtpTransport` in `@rafters/mail/send` takes, and `RESEND_SMTP` is the address its connection opens to, through `socketConnection` from `@rafters/mail-cloudflare` on a Worker. Resend is handed the exact bytes mail wrote. Hearing back: `verifyWebhook` says whether a webhook really came from Resend, and `fromResend` turns it into the events mail records for every provider.
