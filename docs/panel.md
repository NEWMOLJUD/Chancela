# Using the panel

For the administrators of a Chancela installation. By the end you will have defined the props, created users and registered an app with its permissions.

The panel has four tabs: **Schema**, **Users**, **Apps** and **Audit log**. A new installation goes through them in that order: the props have to exist before a user can hold a value or an app can be allowed to read one.

## 1. Schema: define the props

A **prop** is one piece of information about a person, such as `role` or `department`. The **schema** is the list of props that exist, each with a type and rules. A value outside the schema is refused, whoever sends it.

To create a prop, open **Schema** → **New key** and fill in:

| Field | Meaning |
|---|---|
| Name | Letters, digits, `_`, `-` and dots. Up to 64 characters. |
| Type | `string`, `integer`, `number`, `boolean` or `string[]` (a list of texts). |
| Required | Every user must have a value. A required key needs a default. |
| Default | The value a new user starts with. Optional for a key that is not required. |
| Allowed values | For `string` and `string[]`: the only values accepted. Leave empty to accept any text. |
| Maximum length | For `string` and `string[]`: the longest text accepted (up to 4,000). |
| Description | Shown to administrators next to the field. |
| Visible to the user | Whether the person sees this prop on their own profile page. They can never edit it. |

**Dots group, they do not nest.** `backoffice.usertype` is one key whose name has a dot. The permissions screen groups keys by the part before the dot, so the props of one system stay together. The stored JSON is flat: `{ "backoffice.usertype": "clerk" }`, never `{ "backoffice": { "usertype": "clerk" } }`.

A typical first schema:

| Key | Type | Required | Default | Allowed values |
|---|---|---|---|---|
| `role` | `string` | yes | `user` | `user`, `administrator` |
| `department` | `string` | no | | |
| `backoffice.usertype` | `string` | no | | `clerk`, `manager` |

### Changing the schema later

- **Adding a required key** writes its default to every existing user, so nobody becomes invalid.
- **Changing a type or narrowing the allowed values** is refused while a stored value would no longer fit. The panel names the users; fix their values first, then change the key.
- **Removing a key** erases its value from every user and every app's permission on it. The panel shows both counts and asks for confirmation. There is no undo.

### Export and import (JSON)

The schema is the specification of the props, and **Export JSON** downloads it as `chancela-schema.json`, a [JSON Schema](https://json-schema.org/) document (draft 2020-12) that describes the props object of one user. Any JSON Schema validator can use it to check props before sending them, and you can keep it in version control or carry it to another installation.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "role": { "type": "string", "enum": ["user", "administrator"], "maxLength": 4000, "default": "user", "x-chancela-selfVisible": true },
    "backoffice.tags": { "type": "array", "items": { "type": "string", "maxLength": 4000 }, "maxItems": 200, "x-chancela-selfVisible": false }
  },
  "required": ["role"],
  "additionalProperties": false
}
```

- `x-chancela-selfVisible` is Chancela's own field ("visible to the user"). Validators ignore it, except those in a strict mode, such as Ajv's default: there, register it (`ajv.addKeyword("x-chancela-selfVisible")`).
- The limit on the total size of one user's props (64,000 characters) has no JSON Schema keyword; it is written in the document's `description`.

**Import JSON** reads a file in the same form. It first shows what it would do (new keys, keys that change, keys already the same) and changes nothing until you confirm. Then:

- **All or nothing.** It follows the same rules as changing one key at a time: a required key needs a default, which is written to the users that lack it, and a change that a stored value would no longer fit is refused, naming the users. If one key is refused, no key is changed.
- **It never removes a key.** A key that is in Chancela and not in the file stays as it is; the preview lists it so you can delete it by hand. Removing a key erases data, so it is never a side effect of an import.
- **It refuses what Chancela cannot enforce.** A rule that Chancela does not apply (`pattern`, `minimum`, nested objects, a `maxItems` of its own…) makes the import fail with the key and the rule, instead of being silently ignored.
- New keys come after the existing ones, in the order of the file. Each key created or changed appears in the audit log, marked as imported.

## 2. Users

Each user is an e-mail. The e-mail is case-insensitive and is the user's id everywhere, including the API.

- **New user**: e-mail, whether the person is an administrator, and the props. The form is generated from the schema; keys with a default come filled in.
- **Edit the props** of a user. Values are checked against the schema.
- **Make administrator** or remove the role: an administrator has the same powers as the root over users, schema and apps. You cannot change yourself.
- **Deactivate** keeps the props and can be undone. A deactivated person cannot sign in, and the API answers `"active": false` with no props for them.
- **Delete permanently** is final. Chancela keeps no backups, and the audit log keeps the e-mail. Prefer deactivating whenever it is enough.
- **Release the Google account**: the first time an e-mail signs in, Chancela remembers which Google account used it. The same e-mail arriving from another Google account is refused until an administrator releases it here. This protects against an e-mail that was reassigned to someone else.
- **Convert a stale root**: after `CHANCELA_FIRST_ROOT_EMAIL` changes, the old root appears as "no longer authorized by the environment". Converting turns it into an ordinary user; you can then promote it if it should stay an administrator.

A common user who signs in sees only **My profile**: their e-mail, their role and the props marked "visible to the user", read only; and **API tokens**, when some app accepts them (see below).

## 3. Apps: register a system

An **app** is one of your systems. It gets a **credential** (a secret it sends with every API call) and a set of permissions. Everything an app may do is decided here and nowhere else.

1. Open **Apps** → **Create app** and give it a name. The panel shows the credential, which starts with `chk_`, **once**. Copy it now and hand it to the app's developer through a secure channel. It is never shown again; if it is lost, rotate it.

2. **Permissions per prop.** For each prop in the schema there are two boxes, **Read** and **Write**, both off. Tick what the app needs:
   - *Read*: the prop appears in the app's answers. A prop without Read does not exist for the app.
   - *Write*: the app may change the prop. Values still go through the schema.
   - They are independent. An app can write a prop it cannot read, and the panel allows that.

   > Write on a prop such as `role` is as powerful as being an administrator of every system that trusts that prop. Grant the minimum, and read the audit log.

3. **Extra powers.** Four boxes, all off. Each one makes a leaked credential more dangerous, so tick only what the app does:
   - **List users**: read the whole directory, not only e-mails the app already knows.
   - **Create users**: add common users (never administrators).
   - **Deactivate users**: reversible.
   - **Remove users**: final, no backup. Capped at 30 per hour per app. Prefer "deactivate".

4. **Sign-in for this app** (optional). If the app will let Chancela sign its users in, list the app's **sites**, one per line, as `https://app.example.org` (up to 10; plain `http://` only for `localhost`). People are only ever sent back to these. Once saved, the panel shows a **sign-in** badge next to the app and, under **Code for the app**, the lines the developer pastes into the app's backend. How it works is in [signin.md](signin.md).

5. **Personal API tokens** (optional). Tick *Allow personal API tokens for this app* if people should be able to use the app without a browser, from a script or an agent. Each person then finds **API tokens** in their own profile, where they create a token for this app (a name, and a validity of up to 365 days), see the ones they have and revoke them. The app sees a token as that person, with the same props. A token is shown once, works for this app alone, and stops working when it expires, when its owner revokes it, when the person is deactivated or deleted, or when you untick this box (which revokes every token made for the app). Creating and revoking are recorded in the audit log.

6. Give the developer the credential, the app's address in Chancela and a link to [api.md](api.md).

Later: **Rotate credential** issues a new one and the old one stops working at once. **Revoke** leaves the app with none. **Delete app** removes it, its permissions, its sites and every sign-in it was given.

## 4. Audit log

Read only. Every sign-in (accepted or refused), every change to users, props, schema, apps, sites and credentials, with who did it (an administrator, an app or the system), to whom, when and from which address. Writes made by apps appear under the app's name. Filter by actor, action or target. Nothing in the panel edits or deletes it, and it never contains a secret, a credential or a token.

## Good to know

- **No backups.** Chancela keeps no copy of what is deleted.
- **Personal data.** Deleting a user is final, but the audit log keeps their e-mail. Deactivating keeps e-mail and props indefinitely. Decide your organization's policy.
- **Spanish** was translated by an AI agent. Have a fluent person review `sandbox/i18n/es.ts` before real use.
- **Not in this version:** other kinds of sign-in, signing someone out of everything from an app, users editing their own props, nested props, bulk edits of users, import and export of users, webhooks, and receiving new versions of this template without redoing your brand.
