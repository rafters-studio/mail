---
"@rafters/mail": patch
"@rafters/mail-cloudflare": patch
---

Log lines carry opaque ids and an error's class, never an error's message, an address or a hold key. The bridge's connection line names the client address only with `LOG_ADDRESS=on`.
