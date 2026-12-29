# @rafters/mail-auth-oauth

This package is a stub. It is the place OAuth login will plug in to `@rafters/mail`, and today it refuses every login.

It exports one type, `OAuthLogin`, and one function of that type, `refuseLogin`:

```ts
type OAuthLogin = (user: string, token: string) => Promise<string | null>;
```

The type has the shape of `ImapStore.login` and `SubmitPorts.login`, with a bearer token where they take a password. `refuseLogin` always resolves `null`, the answer those ports give to a refused login. It does not parse, verify, log or store the token.

## What it will do

Deployers whose identities live with an outside provider (AWS, Okta, Clerk) will log a client in with a bearer token, carried by SASL OAUTHBEARER (RFC 7628), and mail will keep no credential store for them. The full design is not yet written. Until it is, IMAP and submission do not advertise OAUTHBEARER and do not call this package.

## What works today

Mail's working login is app passwords. Use those.

## License

MIT
