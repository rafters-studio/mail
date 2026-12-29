---
"@rafters/mail-cloudflare": minor
---

The bridge lets a mail app reach the Worker. Mail apps speak TCP and Workers take WebSockets, so the bridge, a small Rust server in `bridge/`, carries the bytes between them and understands none of them. It listens on one port for IMAP and one for submission, and needs three settings: `TARGET_URL` and `TARGET_URL_SUBMIT`, which are the Worker's `/imap` and `/submit`, and `BRIDGE_SECRET`, the same secret the Worker has. In front of it goes a proxy that ends TLS and passes on the client's address in a PROXY line, as `bridge/fly.toml` sets up on Fly for ports 993 and 465. Build it from this repository with its `Dockerfile`; it is not on npm.
