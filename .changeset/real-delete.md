---
"@rafters/mail": minor
"@rafters/mail-cloudflare": minor
---

Deleting mail erases it: an expunged message's bytes and delivery row go after 35 minutes 10 seconds, or when a retention rule set with `setRetention` ends. `Blobs` and `Deliveries` gain `erase`, and `R2Like` gains `delete`. A FETCH of only messages no longer held answers a tagged NO. An IMAP session silent for 30 minutes outside IDLE is logged out. See `docs/storage.md`.
