---
"@rafters/mail": patch
"@rafters/mail-cloudflare": patch
---

Two mail apps can change the flags of one message at the same time, and neither undoes the other. Reading a message or marking it adds to or takes from the flags the mailbox holds, not the ones the app last saw. A store of your own must do the same: `ImapStore.setFlags` now takes `"add"`, `"remove"` or `"replace"` before the flags, applies it to what the store holds at that moment, and gives the flags held afterwards.
