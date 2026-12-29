---
"@rafters/mail": minor
---

`@rafters/mail/masked`: `createMasker({ directory })` gives a function that makes a masked address for a person to give out, such as three random words at your domain, labelled with where it went. `maskStyleSchema` says how it reads: three words, or two words and four digits, joined in camel case, by underscores or by periods. It picks an address the directory does not hold and returns the row for you to write, and only at a domain with `masking` on. Once the row's `enabled` is off, mail to that address is accepted and dropped.
