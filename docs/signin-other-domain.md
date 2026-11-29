# Sign in with Chancela: app on another domain

For the developer of an app that does not share a domain with Chancela, such as `app.example.com` with Chancela at `chancela.example.org`, or an app on `workers.dev`. By the end, someone who signed in to Chancela is signed in to your app through a redirect, and you hold a token of your own for them.

If your app runs under the same parent domain as Chancela, read [signin-same-domain.md](signin-same-domain.md): the code is the same, but no redirect is needed.

## Before you start

- An administrator has registered your app in the panel and given you its **credential** (`chk_…`). Keep it on your server only. See [api.md](api.md#credential).
- An administrator has listed your app's **site** (`https://app.example.com`; `http://localhost:3000` is accepted for development) under *Sites of this app*. Chancela sends people back only to registered sites. The panel shows the badge **sign-in by redirect** next to your app.

## The routes, in order

Cookies do not cross domains, so nothing from Chancela reaches your app by itself. Your app sends the person to Chancela and receives them back with a one-time code, which it trades for a token. Two routes are involved; your app only ever calls the first one.

### 1. Ask Chancela who this is

Your backend, on a request that carries no token yet:

```
POST https://chancela.example.org/api/v1/sessions/check
Authorization: Bearer chk_…
Content-Type: application/json

{ "token": null, "return_url": "https://app.example.com/orders" }
```

Answer:

```json
{ "valid": false, "login_url": "https://chancela.example.org/auth/app/start?app=app_x7f…&return=https%3A%2F%2Fapp.example.com%2Forders" }
```

`return_url` is where the person should land afterwards: usually the address they asked for. It must be on one of your registered sites, or the answer is `422 return_url_not_allowed`. Without `return_url`, `login_url` is `null`.

### 2. Send the person to `login_url`

Redirect the browser to the `login_url` you received. Never build it yourself: Chancela did, with your app's id and the return address already checked.

```
GET https://chancela.example.org/auth/app/start?app=app_x7f…&return=https%3A%2F%2Fapp.example.com%2Forders
```

Chancela checks that the app exists and that `return` is on one of its sites. If either fails, the person sees an error page and is not redirected anywhere. Then:

- If the person is **not signed in** to Chancela, they go through the Google sign-in and come back to this same route.
- If they **are** signed in, nothing is shown.

### 3. Chancela sends the person back with a code

```
302 → https://app.example.com/orders?chancela_code=K9d…
```

The code lasts **60 seconds**, works **once** and only for your app. A person can get at most 30 codes in ten minutes; past that, Chancela shows them an error page.

### 4. Trade the code for a token

The same call as step 1, with the code as `token`:

```
POST https://chancela.example.org/api/v1/sessions/check
{ "token": "K9d…", "return_url": "https://app.example.com/orders?chancela_code=K9d…" }
```

Answer:

```json
{ "valid": true, "email": "ana@example.org", "expires_at": 1764460800000, "props": { "role": "user" }, "token": "7Hs…" }
```

`token` is yours: store it in a cookie of your app (`HttpOnly; Secure; SameSite=Lax`). The code is now used up. Then redirect the person to the same address **without** `chancela_code`, so the code does not stay in their address bar and history. (Chancela strips an old `chancela_code` from `return_url` itself, so passing the current address is fine.)

### 5. Every later request

Send the token from your cookie as `token`. The answer is `valid: true` with e-mail and props, or `valid: false` with a fresh `login_url` when the token no longer opens anything: the person signed out of Chancela, the 12-hour session ended, or they were deactivated. Send them to `login_url` again; nothing else is needed.

## The code

The same lines as the panel shows under *Code for the app*. The lookup order of `token` is what makes steps 4 and 5 and the same-domain case all work with one block:

```js
// On every request, in your app's backend:
const token = query.chancela_code ?? cookies["app_session"] ?? cookies["__Secure-chancela-public-session-token"];
const answer = await fetch("https://chancela.example.org/api/v1/sessions/check", {
  method: "POST",
  headers: { Authorization: "Bearer " + CHANCELA_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ token, return_url: currentUrl }),
}).then((response) => response.json());

if (!answer.valid) return redirect(answer.login_url);        // steps 1–2: send them to Chancela
if (answer.token) setCookie("app_session", answer.token);    // step 4: keep the token; then redirect without ?chancela_code
// answer.email and answer.props: the person is signed in.
```

## Error pages the person may see

These come from `/auth/app/start` and mean the app sent something wrong. They are shown to the person, in their language, with no redirect.

| The page says | Why |
|---|---|
| The app that sent you here is not registered | `app` is not the id of a registered app. Check the `login_url` you redirect to. |
| …asked to send you back to an address that is not registered | `return` is not on one of your sites. Ask the administrator to add the site, or fix `return_url`. |
| Too many sign-ins in a short time | More than 30 codes for this person in ten minutes. Your app is probably redirecting in a loop: check that you store the token after step 4. |

## What to know

- **Ask on every request**, or at least often. The answer is only true at the moment you ask.
- **To sign someone out of your app alone**, delete your `app_session` cookie. Your app cannot end the person's session at Chancela.
- **Known limit: someone can be signed in as another person on purpose.** Your app keeps nothing between step 2 and step 3. An attacker can sign in as themselves, copy the address of step 3 and get a victim to open it within 60 seconds: the victim is then using the attacker's account in your app without noticing. If that matters for your app (people type things into it that the account's owner should not see), set a random value in a cookie before step 2, add it to `return_url` as a query parameter, and in step 4 refuse a code whose `return_url` value does not match the cookie.
- **Your app still needs its own protection against forged requests (CSRF)** for what people do in it.
- A `401` from `sessions/check` means your **credential** is wrong, never the person's token. A bad token is an ordinary `200` with `valid: false`.
