---
"@rafters/mail": minor
---

`@rafters/mail/message` writes an email as the bytes to send. `createMail({ domain })` gives three functions. `compose` writes a new message from one document, as text and as HTML every mail client keeps. `replyTo` answers a message: it quotes it and writes `In-Reply-To` and `References`, so the reply threads, and `all: true` answers everyone. `forward` passes a message on, and `attach: true` attaches the original's bytes as well, which must be 7bit. A message that cannot be written throws `MailWriteError`, with a `code` and the `field` at fault, before anything is written. `@rafters/mail/document` has the schemas for what a message says: paragraphs, lists, quotes and forwards, with links, emphasis and line breaks. `@rafters/mail/address` has those for the addresses it is from and to.
