# Chancela API

For the developers of the apps that use a Chancela installation. Base address: `https://<your Chancela>/api/v1`.

Your app can use Chancela in two ways, together or apart:

- **Let Chancela sign people in.** One call tells you who is signed in, with their props, or where to send them to sign in. See [signin.md](signin.md).
- **Keep your own sign-in** and only ask for the props of an e-mail, with the `/users` routes below.

> ## ⚠️ If your app has its own sign-in: verify the e-mail before you ask
>
> When you ask about an e-mail (the `/users` routes), Chancela trusts that **your app** has verified that the person owns it: it only answers "what are the props of this e-mail?".
>
> If your app accepts an e-mail that was not verified (typed in a form, taken from an unverified account, read from a parameter the visitor controls), it will hand **another person's props**, and whatever permissions they imply, to whoever asked. With Google or any OpenID Connect sign-in, require `email_verified: true`.

## Credential

An administrator creates your app in the panel and gives you its credential, which looks like `chk_…`. It is shown once: store it as a secret, on your server only, never in a browser or a mobile app. Send it in every request:

```
Authorization: Bearer chk_...
```

If it leaks, ask the administrator to rotate it; the old one stops working at once. Wrong credentials are counted per client address: after 20 in ten minutes, that address gets `429 too_many_attempts` until the window ends.

## What your app can see and do

The administrator decides, **prop by prop**, whether your app can *read* it and whether it can *write* it. The two are independent. A prop you cannot read does not exist for you: it never appears in an answer. Listing, creating, deactivating and removing users are four separate permissions, all off unless the administrator turned them on.

An example. With read on `role` and read + write on `backoffice.usertype`:

```bash
curl https://chancela.example.org/api/v1/users/ana@example.org \
  -H "Authorization: Bearer $CHANCELA_KEY"
```

```json
{ "email": "ana@example.org", "active": true, "props": { "role": "user", "backoffice.usertype": "clerk" } }
```

## Routes

The e-mail is the id of a user. It is case-insensitive; encode it in the address (`ana%40example.org`).

| Route | Does | Needs |
|---|---|---|
| `POST /sessions/resolve` | Says who is signed in, or where to send them to sign in. | a valid credential |
| `POST /tokens/resolve` | Says who holds a personal API token made for your app. | a valid credential, and "personal API tokens" on |
| `GET /users/:email` | The user, with the props you can read. | a valid credential |
| `PATCH /users/:email` | Changes the props you send. | write on each key sent |
| `GET /users` | The users, in pages. | "list users" |
| `POST /users` | Creates a common user. | "create users" |
| `POST /users/:email/deactivate` | Deactivates the user (reversible, by an administrator). | "deactivate users" |
| `DELETE /users/:email` | Removes the user for good. | "remove users" |

### `POST /sessions/resolve`

The whole sign-in for your app, in one call. Send whatever token you have and where the person is; the answer is who they are, or where to send them. (`POST /sessions/check` is the first name of this route and still works.)

| Field | |
|---|---|
| `token` | What you have: your own cookie's value, or the `chancela_code` that just arrived in the address. May be missing or `null`. |
| `return_url` | Where the person should land after signing in: usually the address they asked for. Must be on one of your app's registered sites. Optional: without it, the front page of your first registered site. |

The one field to act on is **`next`**: an address to send the person to, or `null` when there is nothing to do.

| Answer | When |
|---|---|
| `{ "valid": true, "next": null, "email", "expires_at", "props" }` | The token is good. `props` are the ones your app can read; `expires_at` is when the sign-in ends, in milliseconds since 1970. |
| `{ "valid": true, "next", "set_cookie", "token", "email", "expires_at", "props" }` | You sent a code, and it is now used up. Send `set_cookie` as a `Set-Cookie` header (it holds `token`, in the `chancela_app_session` cookie) and redirect to `next`: the same address, without the code. |
| `{ "valid": false, "next" }` | Missing, wrong, expired, signed out, or the user was deactivated. Send the person to `next`, Chancela's sign-in page. It is `null` only when your app has no registered site. `login_url` carries the same value, for apps written before `next` existed. |
| `422 return_url_not_allowed` | `return_url` is not on a site registered for your app. |

A token that opens nothing is an ordinary `200` answer, never an error: a `401` always means your *credential* is wrong. How the token reaches you, and the whole flow with examples, is in [signin.md](signin.md).

### `GET /users/:email`

Answers `{ "email", "active", "props" }`. A user that does not exist is a `404`. A **deactivated** user answers `"active": false` and no props: block that person in your app.

### `PATCH /users/:email`

```json
{ "props": { "backoffice.usertype": "manager", "backoffice.note": null } }
```

- Only the keys you send change. `null` removes a key (a required key cannot be removed).
- Every value is checked against the schema (type, allowed values, length), even when you have write permission.
- **All or nothing**: one key that is forbidden or invalid refuses the whole request, and nothing is written.
- The answer is the user as you can see them. A prop you can write but not read is stored and does not appear.
- A deactivated user cannot be changed (`409 user_inactive`).

### `GET /users?limit=50&cursor=…`

Answers `{ "users": [ … ], "next_cursor": "…" }`, ordered by e-mail, at most 100 per page (50 by default). Send `next_cursor` back as `cursor` to get the next page; `null` means there are no more.

### `POST /users`

```json
{ "email": "eva@example.org", "props": { "backoffice.usertype": "clerk" } }
```

You can fill only the keys you can write; the others get the default of the schema. If a required key has no default and you cannot write it, the creation is refused (`422 missing_required`). Answers `201` with the user. Apps always create common users, never administrators.

### `POST /users/:email/deactivate` and `DELETE /users/:email`

Deactivating keeps the props and can be undone by an administrator. Removing is **final**: there is no backup. Prefer deactivating. An app can remove at most 30 users per hour (`429 delete_limit` after that). Administrators of Chancela cannot be deactivated or removed by apps (`403 user_protected`).

### `POST /tokens/resolve`

For apps that also answer scripts and agents, which have no browser to sign in with. When the administrator allows **personal API tokens** for your app, each person can create tokens for it in their own Chancela profile (`/me`). A token looks like `cht_…`. The person sends it to **your app**, the usual way being `Authorization: Bearer cht_…`, and your app asks Chancela who holds it:

```bash
curl -X POST https://chancela.example.org/api/v1/tokens/resolve \
  -H "Authorization: Bearer $CHANCELA_KEY" -H "Content-Type: application/json" \
  -d '{ "token": "cht_…" }'
```

```json
{ "valid": true, "email": "ana@example.org", "expires_at": 1764460800000, "props": { "role": "user" } }
```

Anything that opens nothing answers `200` with `{ "valid": false }`: an unknown, expired or revoked token, one made for another app, a deactivated person, or an app where tokens were switched off. As with `sessions/resolve`, a `401` is always about your credential, and you should ask on every request: the answer is only true at the moment you ask.

A token is valid for 1 to 365 days (90 unless the person chose otherwise) and each person can hold 10 per app. It never works as a sign-in: `sessions/resolve` does not accept it. Your own credential (`chk_…`) and people's tokens (`cht_…`) are different things: never accept a `chk_` from outside, and never send a `cht_` anywhere but this route.

## Errors

Every error has this form. Check `code`, which never changes; `message` is in English, for whoever is debugging.

```json
{ "error": { "code": "prop_not_writable", "message": "This app is not allowed to write the prop 'role'.", "key": "role" } }
```

| Status | `code` | Meaning |
|---|---|---|
| 400 | `invalid_body` | The body is not the JSON object expected. |
| 401 | `unauthorized` | The credential is missing, wrong, rotated or revoked. |
| 403 | `prop_not_writable` | You cannot write `key` (it may not even exist). |
| 403 | `not_allowed` | Your app does not have the permission for this route. |
| 403 | `user_protected` | This user cannot be deactivated or removed by apps. |
| 404 | `user_not_found` | No user has this e-mail. |
| 404 | `not_found` | The route does not exist. |
| 409 | `user_exists` | A user with this e-mail already exists. |
| 409 | `user_inactive` | The user is deactivated. |
| 422 | `invalid_email` | The e-mail is not valid. |
| 422 | `invalid_value` | The value of `key` does not fit the schema (`reason`: `wrong_type`, `not_allowed` or `too_long`). |
| 422 | `required_prop` | `key` is required and cannot be removed. |
| 422 | `missing_required` | The required `key` has no value. |
| 422 | `unknown_prop` | `key` is not in the schema. |
| 422 | `return_url_not_allowed` | `return_url` is not on one of the sites registered for your app. |
| 422 | `props_too_large` | The props of one user are limited to 64,000 characters. |
| 429 | `too_many_attempts` | Too many wrong credentials came from your address. Wait ten minutes. |
| 429 | `delete_limit` | Your app removed 30 users in this hour. |

## Good practice

- If Chancela signs people in for you, call `sessions/resolve` on every request: it already brings the props.
- If your app has its own sign-in, ask Chancela when the person signs in (and again from time to time), instead of copying the directory.
- Treat `"active": false` and `404` as "no access".
- Everything your app writes, deactivates or removes is recorded in Chancela's audit log under your app's name.
