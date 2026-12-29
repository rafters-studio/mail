---
"@rafters/mail": patch
"@rafters/mail-cloudflare": patch
---

Only a message still marked deleted is removed. One that was un-deleted in another mail app stays, even when the app that marked it closes the mailbox or expunges before it has heard. A store of your own must do the same: `ImapStore.expunge` removes only what is still marked, and gives the UIDs it removed.
