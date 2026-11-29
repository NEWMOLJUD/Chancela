# Sign in with Chancela: app on the same domain

For the developer of an app that runs under the same parent domain as Chancela, such as `app.example.org` next to `chancela.example.org`. By the end, someone who signed in to Chancela is signed in to your app, with no sign-in page of your own.

If your app runs anywhere else, read [signin-other-domain.md](signin-other-domain.md) instead. The code is the same; what differs is how the token reaches you.

## Before you start

- An administrator has registered your app in the panel and given you its **credential** (`chk_…`). Keep it on your server only. See [api.md](api.md#credential).
- An administrator has listed your app's **site** (`https://app.example.org`) under *Sites of this app*. The panel then shows the badge **shared cookie** next to your app, and the domain the cookie is set for.
- Chancela and your app are on a **domain your organization owns**. Browsers refuse cookies set for shared domains such as `workers.dev` or `github.io`; the panel warns when that is the case, and your app then has to use the [redirect](signin-other-domain.md) instead.

## How it works

1. A person signs in to Chancela with Google.
2. Chancela sets a cookie named `__Secure-chancela-public-session-token` for the parent domain, for example `example.org`. The browser now sends it to every site under that domain, including yours. It never opens Chancela's own panel: it is a separate token that only means something to the API.
3. On each request, your backend reads that cookie and sends its value to Chancela:

   ```
   POST https://chancela.example.org/api/v1/sessions/check
   Authorization: Bearer chk_…
   Content-Type: application/json

   { "token": "<the cookie's value>", "return_url": "<the address the person asked for>" }
   ```

4. Chancela answers who the person is, with the props your app may read:

   ```json
   { "valid": true, "email": "ana@example.org", "expires_at": 1764460800000, "props": { "role": "user" } }
   ```

   Or, if the token opens nothing (no cookie, signed out, expired, user deactivated):

   ```json
   { "valid": false, "login_url": "https://chancela.example.org/auth/app/start?app=app_…&return=https%3A%2F%2Fapp.example.org%2Forders" }
   ```

   Send the person to `login_url`. They sign in at Chancela (or are already signed in) and come back to `return_url` with the cookie set and a one-time code in the address, which the code below also accepts.

5. When the person signs out of Chancela, the token stops working at once. Your next `sessions/check` answers `valid: false`.

## The code

The same lines as the panel shows under *Code for the app*. In your backend, on every request:

```js
const token = query.chancela_code ?? cookies["app_session"] ?? cookies["__Secure-chancela-public-session-token"];
const answer = await fetch("https://chancela.example.org/api/v1/sessions/check", {
  method: "POST",
  headers: { Authorization: "Bearer " + CHANCELA_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ token, return_url: currentUrl }),
}).then((response) => response.json());

if (!answer.valid) return redirect(answer.login_url);        // not signed in: send them to Chancela
if (answer.token) setCookie("app_session", answer.token);    // only happens in the redirect flow
// answer.email and answer.props: the person is signed in.
```

Most of the time the shared cookie is what you send. After a trip to `login_url`, the person also comes back with `?chancela_code=…` in the address: the code takes priority, Chancela trades it for a token of your own in `answer.token`, and the person has both the shared cookie and your `app_session` cookie. Either one works; keep the three-way lookup as it is.

`return_url` must be on one of your registered sites, or the answer is `422 return_url_not_allowed`. Pass the address the person is at: Chancela strips any old `chancela_code` from it.

## What to know

- **Ask on every request**, or at least often. The answer is only true at the moment you ask. If you cache it for five minutes, someone who signed out of Chancela stays signed in to your app for five minutes.
- **Every site under the parent domain receives this cookie, and any of them can set it.** A compromised site under `example.org` could plant a cookie and sign a visitor in to your app as someone else. Use the shared cookie only when every site under that domain is yours and trusted.
- **To sign someone out of your app alone**, there is nothing to delete on your side: the cookie belongs to Chancela. Send the person to Chancela to sign out, or keep your own session on top of this one.
- **Your app still needs its own protection against forged requests (CSRF)** for what people do in it. Chancela only tells you who they are.
- A deactivated user answers `valid: false`, the same as a signed-out one.
