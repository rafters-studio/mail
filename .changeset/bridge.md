---
"@rafters/mail-cloudflare": minor
---

The bridge lets a mail app reach the Worker. Mail apps speak TCP and Workers take WebSockets, so the bridge, a small Rust server in `bridge/`, carries the bytes between them and understands none of them. It listens on one port for IMAP and one for submission, and needs `TARGET_URL`, `TARGET_URL_SUBMIT` and `BRIDGE_SECRET`. In front of it goes a proxy that ends TLS and passes on the client's address in a PROXY line, as `bridge/fly.toml` sets up on Fly for ports 993 and 465. Build it from this repository with its `Dockerfile`; it is not on npm.
