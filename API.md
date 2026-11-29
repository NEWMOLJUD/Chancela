# Chancela API

For the developers of the apps that use a Chancela installation. Base address: `https://<your Chancela>/api/v1`.

> ## ⚠️ Verify the e-mail before you ask
>
> Chancela trusts that **your app** has verified that the person owns the e-mail it sends. Chancela does not sign anyone in to your app: it only answers "what are the props of this e-mail?".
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
| 422 | `props_too_large` | The props of one user are limited to 64,000 characters. |
| 429 | `too_many_attempts` | Too many wrong credentials came from your address. Wait ten minutes. |
| 429 | `delete_limit` | Your app removed 30 users in this hour. |

## Good practice

- Ask Chancela when the person signs in to your app (and again from time to time), instead of copying the directory.
- Treat `"active": false` and `404` as "no access".
- Everything your app writes, deactivates or removes is recorded in Chancela's audit log under your app's name.
