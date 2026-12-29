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

Text that must be erasable is not written to SQLite, because deleting a row does not remove its text and the application cannot make it. `PRAGMA secure_delete`, `wal_checkpoint` and `VACUUM` are refused in D1 and in Durable Objects. So `deliveries` holds no sender or recipient, and a mailbox holds a keyed hash of a Message-ID and its Date, never the Message-ID. For a Sent copy and a notice, which mail writes, it is of the Message-ID alone.

`submissions`, `sends` and `send_events` still hold subjects, visible Message-IDs and recipients. A retry answers from them, so they need their own decision.

## Deleting

Deleting means unreadable after a stated window. It does not mean every trace is gone at once.

With no retention rule, a message's bytes and delivery row are erased 35 minutes 10 seconds after EXPUNGE: 30 minutes for a silent session not in IDLE to be logged out, and 300 seconds and 10 seconds for a tell that was lost to come again and be answered. A session in IDLE is told at once and is never logged out for being silent. Until the erase another session may still ask for the message. After it a FETCH of the message alone answers NO, and a session that only ever sends FETCH is refused the same way, however long it stays.

With a retention rule, set with `setRetention(until)` on the mailbox object, the bytes stay until the rule ends, and a session that has not been told can still read them. A new session does not see the message. Nothing in this package sets a rule yet. Whatever first does must let the person see that the rule exists.

What stays, on Cloudflare:

| Where                                    | What                                                                                 | For how long                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| The mailbox object's SQLite              | A tombstone: UID, blob key, keyed hash of the Message-ID and Date, flags, size, date | As long as the mailbox. A delivery matching it is dropped, so deleted mail does not come back. |
| D1, through Time Travel                  | The deleted `deliveries` row: blob key, mailbox, date, how it came                   | 30 days on a paid plan, 7 on the free plan, with no documented way to turn it off              |
| Durable Objects, through recovery        | Earlier states of the mailbox's SQLite                                               | 30 days                                                                                        |
| D1 `submissions`, `sends`, `send_events` | Subject, visible Message-ID, recipients of what was sent                             | Until the send log has its own rule. Deleting these makes a retry send again.                  |

The D1 and Durable Object periods are Cloudflare's documented figures and have not been measured here. Nor has R2 after a delete, how late a production alarm runs, or what real mail apps do at the logout, in IDLE or on the NO.

Sent has no way to delete yet: LIST shows only INBOX.

## Rotating the secret

Rotation is not supported. A new secret gives every message a new key and a new Message-ID hash, so a redelivery no longer matches what is held, and a retry no longer matches its hold key and can send again. Do not change `BLOB_SECRET` on a deployment holding mail.
