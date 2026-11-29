# Security

## Reporting a problem

Please do not open a public issue for a vulnerability. Report it privately through GitHub (**Security** → **Report a vulnerability**) in the repository of the Chancela template. If the problem is in *your organization's* installation (a leaked credential, a wrong permission), talk to its administrators instead.

## How Chancela protects an installation

- **Sign-in to the panel** is Google only, with the authorization code flow, `state`, `nonce` and PKCE. Chancela requires `email_verified` and checks the audience, issuer and expiry of the ID token. The token is received directly from Google over HTTPS, in answer to a request that carries the client secret; its signature is not verified a second time.
- **Sessions** are a random token in a `__Host-` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`), valid for 12 hours. The database stores only its SHA-256 hash. The user is looked up again on every request, so deactivating or demoting someone takes effect at once.
- **An e-mail is tied to the Google account that first used it.** The same e-mail arriving from another account is refused until an administrator releases it. The root is the exception: its authority is the environment setting.
- **The panel's routes** accept changes only with a header that Chancela's own pages add, and only when the browser reports the same origin. Pages carry a strict Content-Security-Policy (no inline or third-party scripts) and cannot be framed.
- **App credentials** are 256 random bits, shown once. The database stores only their SHA-256 hash and a short prefix to recognise them. Wrong credentials are counted per client address: after 20 in ten minutes, that address is refused for the rest of the window.
- **Apps** see and write only the props ticked for them, and every write passes through the schema. Listing, creating, deactivating and removing users are off by default. Apps cannot create, deactivate or remove administrators, and removals are capped at 30 per hour per app.
- **The audit log** records sign-ins (accepted and refused), every change to users, props, schema, apps and credentials, with who, when and from where. Nothing in the app edits or deletes it, and it never holds a secret, a credential or a token.

## What is your responsibility

- **Whoever controls the Cloudflare account controls Chancela**: they can change the root e-mail and read the database. Protect that account with two-factor authentication.
- **Write permission on a prop such as `role` is as powerful as being an administrator** of every system that trusts that prop. Grant the minimum, and read the audit log.
- **Each app must verify the e-mail before asking Chancela about it.** See the warning at the top of [API.md](API.md).
- **"List", "create" and above all "remove users" make a leaked credential much worse.** Removal is final and Chancela has no backup of its own.
- **Personal data**: deleting a user is final, but the audit log keeps their e-mail. Deactivating keeps the e-mail and the props indefinitely.

## Known limits of this version

- An app that receives `403 user_protected` when trying to deactivate or remove someone can infer that the person is an administrator of Chancela.
- A schema change is checked and then written in two steps. A prop written by an app in the instant between them could be left outside the new rule.
- Behind a proxy that does not report the public address (own Linux server), the origin check of the panel and the Google redirect URI can fail. The service then refuses to work; it does not become less safe.
