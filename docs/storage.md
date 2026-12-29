# Storage

What `@rafters/mail-cloudflare` keeps, and where. A deployment starts empty: there is no migration from an earlier layout.

## Blob keys

An object's key is `<mailbox>/<HMAC-SHA256 of "blob", a NUL, the mailbox, a NUL and the bytes, in hex>`, keyed with `BLOB_SECRET`. The same bytes in two mailboxes are two objects, so one person's copy can go without touching another's. The key does not hide what is stored: R2 lists an MD5 of every object, and every permission that can list the bucket can read the mail in it. Mail does not encrypt what it stores.

## BLOB_SECRET

Every Worker that stores or reads mail needs the same value: receiving, IMAP, submission and sending. In the examples the submission object lives in the IMAP Worker, so that is three commands:

    pnpm exec wrangler secret put BLOB_SECRET --name mail-example
    pnpm exec wrangler secret put BLOB_SECRET --name mail-example-imap
    pnpm exec wrangler secret put BLOB_SECRET --name mail-example-sending

With it unset, receiving fails rather than storing mail under a weak key, and a mailbox refuses to pull rather than skipping mail it cannot hash.

## Mailbox ids

A mailbox id is part of every object key, so anyone who can list the bucket can read it and count the objects under it. Use an opaque id, such as a UUIDv7, and never an address or a name. You mint these ids and mail adds only `/Sent`. It does not check them.

## What SQLite holds

Text that must be erasable is not written to SQLite, because deleting a row does not remove its text and the application cannot make it. `PRAGMA secure_delete`, `wal_checkpoint` and `VACUUM` are refused in D1 and in Durable Objects. So `deliveries` holds no sender or recipient, and a mailbox holds a keyed hash of a Message-ID, never the Message-ID.

`submissions`, `sends` and `send_events` still hold subjects, visible Message-IDs and recipients. A retry answers from them, so they need their own decision.

## Rotating the secret

Rotation is not supported. A new secret gives every message a new key and a new Message-ID hash, so a redelivery no longer matches what is held, and a retry no longer matches its hold key and can send again. Do not change `BLOB_SECRET` on a deployment holding mail.
