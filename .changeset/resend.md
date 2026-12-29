---
"@rafters/mail-resend": minor
---

Sending through Resend takes two settings, `RESEND_SMTP` and `resendLogin(apiKey)`, for `smtpTransport` in `@rafters/mail/send`, so Resend is handed the exact bytes mail wrote. Hearing back takes two functions: `verifyWebhook` says whether a webhook really came from Resend, and `fromResend` turns it into the events mail records for every provider.
