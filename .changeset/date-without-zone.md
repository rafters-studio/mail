---
"@rafters/mail": patch
---

A Date with seconds and no time zone is read as no date, since RFC 5322 asks for a zone. The reader took its seconds for the zone, so it gave the time to the minute.
