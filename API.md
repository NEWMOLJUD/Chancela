# Chancela API

For the developers of the apps that use a Chancela installation. Base address: `https://<your Chancela>/api/v1`.

Your app can use Chancela in two ways, together or apart: **let it sign people in** (see [Signing people in with Chancela](#signing-people-in-with-chancela)), or keep its own sign-in and only ask for the props of an e-mail.

> ## ⚠️ If your app has its own sign-in: verify the e-mail before you ask
>
> When you ask about an e-mail (the `/users` routes), Chancela trusts that **your app** has verified that the person owns it: it only answers "what are the props of this e-mail?".
>
> If your app accepts an e-mail that was not verified (typed in a form, taken from an unverified account, read from a parameter the visitor controls), it will hand **another person's props**, and whatever permissions they imply, to whoever asked. With Google or any OpenID Connect sign-in, require `email_verified: true`.

## Credential

An administrator creates your app in the panel and gives you its credential, which looks like `chk_…`. It is shown once: store it as a secret, on your server only (never in a browser or a mobile app). Send it in every request:

```
Authorization: Bearer chk_...
```

If it leaks, ask the administrator to rotate it; the old one stops working at once.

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

## Signing people in with Chancela

Someone who signed in to Chancela is signed in to your app too, and signing out of Chancela signs them out of your app. Your backend makes **one call**, the same whether your app is on Chancela's domain or anywhere else:

```
POST /sessions/check        { "token": "…", "return_url": "https://your.app/the/page/they/asked/for" }
```

Before anything, ask the administrator to register the sites of your app (such as `https://your.app`) in the panel: Chancela only ever sends people back to those.

```js
// On every request, in your app's backend:
const token = query.chancela_code ?? cookies["app_session"] ?? cookies["__Secure-chancela-public-session-token"];
const answer = await fetch("https://chancela.example.org/api/v1/sessions/check", {
  method: "POST",
  headers: { Authorization: "Bearer " + CHANCELA_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ token, return_url: currentUrl }),
}).then((response) => response.json());

if (!answer.valid) return redirect(answer.login_url);        // not signed in: send them to Chancela
if (answer.token) setCookie("app_session", answer.token);    // HttpOnly; Secure; SameSite=Lax
// answer.email and answer.props: the person is signed in.
```

What happens behind those lines:

- **Your app is under the same parent domain as Chancela** (`chancela.example.org` and `app.example.org`). When someone signs in to Chancela, their browser gets the cookie `__Secure-chancela-public-session-token` for `example.org`, so it arrives at your app by itself. You send its value and get the person. No redirect, no cookie of your own. This needs a domain of your own: browsers refuse such cookies on shared ones like `workers.dev`.
- **Your app is anywhere else.** No cookie reaches you, so the answer is `valid: false` with a `login_url`. Send the person there: they sign in at Chancela (or are already signed in) and come back to `return_url` with `?chancela_code=…` added. You send that code as `token`: the answer carries a `token` of your own, which you keep in a cookie and send from then on.

Either way you never handle the sign-in itself, never store who the person is, and never build or validate an address.

### `POST /sessions/check`

| Field | |
|---|---|
| `token` | What you have: the shared cookie, your own cookie, or the code that just arrived. May be missing or `null`. |
| `return_url` | Where the person should land after signing in: usually the address they asked for. Must be on one of your app's registered sites. Optional, but without it there is no `login_url`. |

| Answer | When |
|---|---|
| `{ "valid": true, "email", "expires_at", "props" }` | The token is good. `props` are the ones your app can read; `expires_at` is when the sign-in ends, in milliseconds. |
| the same, plus `"token"` | You sent a code. Keep `token` in a cookie of your own: the code is now used up. |
| `{ "valid": false, "login_url" }` | Missing, wrong, expired, signed out, or the user was deactivated. Send the person to `login_url` (`null` if you sent no `return_url`). |
| `422 return_url_not_allowed` | `return_url` is not on a site registered for your app. |

A token that opens nothing is an ordinary `200` answer, never an error: a `401` always means your *credential* is wrong.

### What to know

- **Ask on every request**, or at least often. The answer is only true at the moment you ask: if you remember it for five minutes, someone who signed out of Chancela stays signed in to your app for five minutes.
- **A code lasts 60 seconds and works once**, only for your app. After trading it, redirect the person to the same address without `chancela_code`, so it does not stay in their address bar and history.
- **To sign someone out of your app alone**, delete your own cookie. Your app cannot end the person's sign-in at Chancela.
- **Known limit: someone can be signed in as another person on purpose.** Since your app keeps nothing between sending the person away and receiving them back, an attacker can sign in as themselves, take the address they are sent back to and get a victim to open it within the 60 seconds: the victim is then using the attacker's account without noticing. If that matters for your app (people type things into it that the account's owner should not see), set a random value in a cookie before redirecting, add it to `return_url`, and refuse a code whose `return_url` value does not match the cookie.
- **The shared cookie reaches every site under the parent domain**, and any of them can also set it. Use it only when every site under that domain is yours.
- Your app still needs its own protection against forged requests (CSRF) for what people do in it.

## Routes

The e-mail is the id of a user. It is case-insensitive; encode it in the address (`ana%40example.org`).

| Route | Does | Needs |
|---|---|---|
| `GET /users/:email` | The user, with the props you can read. | a valid credential |
| `PATCH /users/:email` | Changes the props you send. | write on each key sent |
| `GET /users` | The users, in pages. | "list users" |
| `POST /users` | Creates a common user. | "create users" |
| `POST /users/:email/deactivate` | Deactivates the user (reversible, by an administrator). | "deactivate users" |
| `DELETE /users/:email` | Removes the user for good. | "remove users" |
| `POST /sessions/check` | Says who is signed in, or where to send them to sign in. See [above](#signing-people-in-with-chancela). | a valid credential |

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

- If Chancela signs people in for you, call `sessions/check` on every request: it already brings the props.
- If your app has its own sign-in, ask Chancela when the person signs in (and again from time to time), instead of copying the directory.
- Treat `"active": false` and `404` as "no access".
- Everything your app writes, deactivates or removes is recorded in Chancela's audit log under your app's name.
