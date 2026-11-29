# Chancela

**The user directory of your organization.** A central register of people, identified by e-mail, each with a set of **props**: a JSON whose format your administration defines. Your other systems read and, when allowed, change those props through an **API**, each with its own credential and its own permissions per key.

Chancela is a white-label template: every organization creates its own repository from it, changes the brand and publishes it. It is built with [Redoma](redoma/README.md) and runs on Cloudflare Workers (the free plan is enough) or on a Linux server.

Chancela is a directory, and it can also **sign people in to your other apps**: someone who signed in here is signed in to them too, whether they are on the same domain or on another. An app that prefers its own sign-in keeps it and only asks Chancela "what are the props of this e-mail?".

- **Panel** for administrators: users, the schema of the props, the apps and their permissions, and an audit log.
- **Per-key permissions**: for every app and every prop, two independent boxes, *read* and *write*. Nothing is allowed by default.
- **Sign-in with Google** for the panel. A common user sees only their own profile, read only.
- **English, Portuguese and Spanish**.

Documents: [API.md](API.md) (for the developers of the apps) · [SECURITY.md](SECURITY.md) · [plan.md](plan.md) (the design, in Portuguese).

## Install it (no terminal needed)

1. **Create your repository.** On GitHub, press **Use this template** → **Create a new repository**. Make it private.

2. **Put your brand in `sandbox/public/label/`** (you can edit these files on GitHub itself):
   - `label.json`: the name, the tagline, the footer and the default language (`"en"`, `"pt"` or `"es"`). The tagline and the footer accept one text, or one per language: `{ "pt": "…", "en": "…", "es": "…" }`.
   - `theme.css`: the colors.
   - `logo.svg` and `favicon.svg`.

3. **Create the Google sign-in.** In the [Google Cloud console](https://console.cloud.google.com/apis/credentials): **Create credentials** → **OAuth client ID** → type **Web application**. In **Authorized redirect URIs** add `https://<your address>/auth/google/callback`. It has to match exactly: you will know the address after step 4, so come back and fix it then. Keep the *client ID* and the *client secret* at hand.

4. **Create the Worker.** In the [Cloudflare dashboard](https://dash.cloudflare.com): **Workers & Pages** → **Create application** → **GitHub** → pick your repository. For the project name, use the `name` written in `wrangler.jsonc`. Leave the build command empty, keep the deploy command it suggests, and press **Save and Deploy**. The page shows your address.

5. **Set the four settings.** In the Worker: **Settings** → **Variables and Secrets** → **Add**, each with type **Secret**:

   | Name | Value |
   |---|---|
   | `CHANCELA_INTERNAL_AUTH_TYPE` | `google` (any other value is a configuration error) |
   | `CHANCELA_GOOGLE_CLIENT_ID` | the client ID from step 3 |
   | `CHANCELA_GOOGLE_CLIENT_SECRET` | the client secret from step 3 |
   | `CHANCELA_FIRST_ROOT_EMAIL` | the Google e-mail of the first administrator |

   Press **Deploy** to apply them. While one is missing or wrong, the login page says which one, by name (never its value).

6. **Open the address and sign in** with the root e-mail. You are in the panel.

From then on, every push to the main branch publishes the new version. The settings stay.

> **Give the project its name before the first publication.** A fresh copy of the template is still named `redoma`. Run `npm install` and `npm run rename chancela` (or your own name) once, on a computer, and commit the result. Renaming a published app later creates a new, empty one.

## Using the panel

- **Schema**: create the keys of the props first. Each has a name, a type (`string`, `integer`, `number`, `boolean` or `string[]`), and optionally a list of allowed values, a maximum length, a default, a description, "required" and "visible to the user". A dot in a name (`backoffice.usertype`) only groups the props of one system; it nests nothing.
  - A new **required** key needs a default, which is written to every existing user.
  - **Changing** a type or narrowing the allowed values is refused while a stored value would no longer fit; the panel names the users.
  - **Removing** a key erases its value from every user and the apps' permissions on it, after a confirmation that shows the counts.
- **Users**: create (e-mail, administrator or not, props), edit the props, promote or demote, deactivate or reactivate, delete. *Deactivating* is reversible and keeps the props; *deleting* is final.
- **Apps**: create an app and copy its credential (it is shown **once**). Then tick, prop by prop, what it may read and write, and the extra powers it needs: list, create, deactivate or remove users. All four start unticked.
- **Audit log**: read only. Who did what, to whom, when and from where.

### The root

The e-mail in `CHANCELA_FIRST_ROOT_EMAIL` signs in without being registered, administers everything, and cannot be deleted, deactivated or demoted. Its power comes from that setting and from nowhere else.

- **Wrong e-mail, or lost Google account?** Nobody is locked out for good: correct the setting in Cloudflare and sign in with the new e-mail.
- **Changing the root.** The old root loses everything at once: it administers nothing and cannot sign in. It stays in the list, marked "no longer authorized by the environment", until an administrator deletes it or converts it into a normal user. If the old root should keep administering, convert it and then promote it.
- Whoever controls the Cloudflare dashboard controls Chancela.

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

`npm run dev` needs the four settings on your machine too: run `npm run secret set NAME` for each (the value is typed at a hidden prompt), and add `http://localhost:3000/auth/google/callback` to the redirect URIs of your Google client. The other commands (publishing from a terminal, running as a Linux service, updating the template) are in [redoma/README.md](redoma/README.md).

## Good to know

- **No backups.** Chancela keeps no copy of what is deleted. Prefer "deactivate" whenever it is enough.
- **Personal data.** Deleting a user is final, but the audit log keeps their e-mail. Decide your organization's policy.
- **Behind your own proxy** (Linux), the address Chancela sees must be the public one, or Google will refuse the redirect URI and the apps will get no shared cookie.
- **Spanish** was translated by an AI agent. Have a fluent person review `sandbox/i18n/es.ts` before real use.
- **Sign-in for your apps.** In the panel, open the app and list its sites (such as `https://app.example.org`); the code its developers need is shown right there, and explained in [API.md](API.md). Apps under the same parent domain as Chancela share a cookie, which needs a domain of your own: browsers refuse it on shared ones like `workers.dev`. Apps anywhere else send people here to sign in and receive them back. The panel says which of the two each app gets. Use the shared cookie only when every site under that domain is yours.
- **Not in this version:** other kinds of sign-in, signing someone out of everything from an app, users editing their own props, nested props, bulk edits, import and export, webhooks, and a way to receive new versions of this template without redoing your brand.

## License

[MIT](LICENSE).
