---
"@rafters/mail": minor
"@rafters/mail-cloudflare": minor
---

Blob keys are per mailbox and keyed: `createReceiver` takes `blobKey`, `SubmitInput` loses `blobKey`, and `SubmitPorts` gains `holdHash`. The Cloudflare Workers need `BLOB_SECRET`. `deliveries` no longer holds `mail_from` or `rcpt_to`, and a mailbox holds a keyed hash of a Message-ID. See `docs/storage.md`.
