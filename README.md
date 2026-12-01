# Chancela

Every system of an organization keeps its own list of users, its own idea of who is an administrator and its own way of signing people in. When someone joins, leaves or changes role, each system has to be updated by hand, and they drift apart.

Chancela solves that with **one directory**. People are identified by e-mail and each has a set of **props**: a JSON whose format your administration defines (for example `role`, `department`, `backoffice.usertype`). Your other systems read and, when allowed, change those props through an API. Each system has its own credential and, for every prop, two separate permissions: *read* and *write*. Nothing is allowed by default.

Chancela can also **sign people in to those systems**: someone who signed in here is signed in to them too, whether they run on the same domain or on another one. A system that prefers its own sign-in keeps it and only asks "what are the props of this e-mail?".

Chancela is a white-label template: your organization creates its own repository from it, puts its brand on it and publishes it. It runs on Cloudflare Workers (the free plan is enough) or on a Linux server, and the panel is in English, Portuguese and Spanish.

## Documentation

| You want to | Read |
|---|---|
| Install Chancela | [Setup](#setup), below |
| Define the props, create users, register an app | [docs/panel.md](docs/panel.md) |
| Sign people in to an app, on the same domain as Chancela or on another one | [docs/signin.md](docs/signin.md) |
| Call the API from an app | [docs/api.md](docs/api.md) |
| Know what is protected and what is your responsibility | [SECURITY.md](SECURITY.md) |

[docs/plan.md](docs/plan.md) is the original design, in Portuguese. [redoma/README.md](redoma/README.md) is the manual of the template Chancela is built on.

## Setup

No terminal is needed, except for naming the project (see the note after step 6).

1. **Create your repository.** On GitHub, press **Use this template** → **Create a new repository**. Make it private.

2. **Put your brand in `sandbox/public/label/`.** You can edit these files on GitHub itself:
   - `label.json`: the name, the tagline, the footer and the default language (`"en"`, `"pt"` or `"es"`). The tagline and the footer accept one text, or one per language: `{ "pt": "…", "en": "…", "es": "…" }`.
   - `theme.css`: the colors.
   - `logo.svg` and `favicon.svg`.

3. **Create the Google sign-in.** In the [Google Cloud console](https://console.cloud.google.com/apis/credentials): **Create credentials** → **OAuth client ID** → type **Web application**. In **Authorized redirect URIs** add `https://<your address>/auth/google/callback`. You only know the address after step 4, so come back and fix it then: it has to match exactly. Download the client's JSON right away; Google may not show the client secret again.

4. **Create the Worker.** In the [Cloudflare dashboard](https://dash.cloudflare.com): **Workers & Pages** → **Create application** → **GitHub** → pick your repository. For the project name, use the `name` written in `wrangler.jsonc`. Leave the build command empty, keep the deploy command it suggests, and press **Save and Deploy**. The page shows your address.

5. **Set the four settings.** In the Worker: **Settings** → **Variables and Secrets** → **Add**, each with type **Secret**:

   | Name | Value |
   |---|---|
   | `CHANCELA_INTERNAL_AUTH_TYPE` | `google` (the only value accepted) |
   | `CHANCELA_GOOGLE_CLIENT_ID` | the `client_id` from step 3 |
   | `CHANCELA_GOOGLE_CLIENT_SECRET` | the `client_secret` from step 3 |
   | `CHANCELA_FIRST_ROOT_EMAIL` | the Google e-mail of the first administrator |

   Press **Deploy** to apply them. While one is missing or wrong, the login page says which one, by name, and repeats these instructions.

6. **Open the address and sign in** with that e-mail. You are in the panel: continue in [docs/panel.md](docs/panel.md).

From then on, every push to the main branch publishes the new version. The settings stay.

> **Name the project before the first publication.** A fresh copy of the template is still named `redoma`. On a computer, run `npm install` and `npm run rename chancela` (or your own name) once, and commit the result. Renaming a published app later creates a new, empty one.

### The root administrator

The e-mail in `CHANCELA_FIRST_ROOT_EMAIL` is the root. It signs in without being registered, administers everything and cannot be deleted, deactivated or demoted. Its power comes from that setting alone.

- **Typed the wrong e-mail, or lost that Google account?** Correct the setting in Cloudflare, press Deploy, and sign in with the new e-mail. Nobody is locked out for good.
- **Changing the root** takes everything from the old one at once: it administers nothing and cannot sign in. It stays in the users list, marked "no longer authorized by the environment", until an administrator deletes it or converts it into a normal user. If the old root should keep administering, convert it and then promote it.
- Whoever controls the Cloudflare dashboard controls Chancela. Protect that account with two-factor authentication.

## On your computer

Needs [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
```

```bash
npm run test
```

```bash
npm run dev
```

`npm run dev` needs the four settings on your machine too. Run `npm run secret set NAME` for each one; the value is typed at a hidden prompt and stored in `.dev.vars`, which Git ignores. Add `http://localhost:3000/auth/google/callback` to the redirect URIs of your Google client. Publishing from a terminal, running as a Linux service and updating the template are in [redoma/README.md](redoma/README.md).

## Behind another domain

Chancela tells Google, the panel and the apps its own address, and by default that is the address the server sees. When people reach the installation through a domain that only forwards to it (a proxy in front of the `workers.dev` address, or your own proxy on Linux), the two differ: Google shows the wrong address or refuses the redirect URI, and the panel refuses changes.

Set one more setting, the same way as the four above: `CHANCELA_PUBLIC_ORIGIN`, with the address people open, such as `https://id.example.org` (only the site, nothing after it). Then register `https://id.example.org/auth/google/callback` in the redirect URIs of your Google client. From then on people sign in only through that address. A domain attached to the Worker itself (**Settings** → **Domains & Routes**) does not need this.

## License

[MIT](LICENSE).
