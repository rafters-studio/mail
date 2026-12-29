---
"@rafters/mail-cloudflare": minor
---

Receiving on Cloudflare: `emailWorker()` is a Worker for Email Routing. It finds the recipient's mailbox in D1, stores the message in R2 exactly as it arrived, and records the delivery. Mail for an address nobody has is refused with "No such user here". Migration `0001_receiving.sql` makes the tables, and you write the directory's rows: mailboxes, domains and addresses. The Worker needs the secret `BLOB_SECRET`, which `docs/storage.md` explains. `d1Directory`, `d1Deliveries` and `r2Blobs` are exported for a Worker of your own, and `examples/cloudflare` is the whole Worker with its wrangler config.
