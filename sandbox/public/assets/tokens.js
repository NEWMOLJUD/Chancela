// "API tokens" in the person's own profile. Plain JavaScript, no dependencies.
// Texts come from the server in the person's language (the "texts" block), and
// every change goes through /api/me/tokens with the header the server asks for.

const TEXTS = JSON.parse(document.getElementById("texts").textContent);
const BOOT = JSON.parse(document.getElementById("boot").textContent);
const root = document.getElementById("tokens");

function t(key, vars = {}) {
  let text = TEXTS[key] ?? key;
  for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (name.startsWith("on")) el.addEventListener(name.slice(2), value);
    else if (name === "class") el.className = value;
    else if (name in el) el[name] = value;
    else el.setAttribute(name, value);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

async function call(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { "X-Chancela-Request": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) {
    location.href = "/login";
    return { ok: false, data: { error: "signed_out" } };
  }
  return { ok: response.ok, data: await response.json().catch(() => ({ error: "unexpected" })) };
}

function problem(data) {
  const text = t(`error.${data.error}`);
  return text === `error.${data.error}` ? `${t("error.unexpected")} (${data.error})` : text;
}

const dates = new Intl.DateTimeFormat(BOOT.lang, { dateStyle: "short" });
const day = (ms) => dates.format(new Date(ms));
const notice = (text, kind = "error") => h("p", { class: `notice ${kind}`, role: "alert" }, text);
const button = (text, onclick, kind = "") => h("button", { type: "button", class: kind, onclick }, text);
const field = (label, input, hint) => h("label", { class: "field" }, h("span", { class: "label" }, label), input, hint ? h("small", {}, hint) : null);
const title = () => h("h2", {}, t("tokens.title"));

/** The new token, shown once: it leaves the screen only when the person says they kept it. */
function reveal(token) {
  root.replaceChildren(title(), notice(t("tokens.once"), "warn"), h("pre", { class: "secret" }, token),
    h("div", { class: "buttons" }, button(t("tokens.copy"), () => navigator.clipboard?.writeText(token)), button(t("tokens.saved"), show, "primary")));
}

async function show() {
  const { ok, data } = await call("GET", "/api/me/tokens");
  if (!ok) return root.replaceChildren(title(), notice(problem(data)));
  const message = h("div");
  const app = h("select", {}, data.apps.map((item) => h("option", { value: item.id }, item.name)));
  const name = h("input", { type: "text", required: true, maxLength: 60 });
  const days = h("input", { type: "number", required: true, min: 1, max: 365, value: 90 });

  const create = async (event) => {
    event.preventDefault();
    const result = await call("POST", "/api/me/tokens", { app: app.value, name: name.value, days: Number(days.value) });
    result.ok ? reveal(result.data.token) : message.replaceChildren(notice(problem(result.data)));
  };
  const revoke = (token) => async () => {
    if (!confirm(t("tokens.revoke_confirm", { name: token.name }))) return;
    const result = await call("DELETE", `/api/me/tokens/${encodeURIComponent(token.id)}`);
    result.ok ? show() : message.replaceChildren(notice(problem(result.data)));
  };

  root.replaceChildren(
    title(),
    h("p", { class: "muted" }, t("tokens.intro")),
    message,
    data.tokens.length ? h("table", { class: "plain" }, data.tokens.map((token) => h("tr", {},
      h("th", { scope: "row" }, token.name, h("small", {}, `${token.app} · `, h("code", {}, `${token.prefix}…`))),
      h("td", {}, t("tokens.expires", { date: day(token.expiresAt) }),
        h("small", {}, token.lastUsedAt ? t("tokens.used", { date: day(token.lastUsedAt) }) : t("tokens.never_used"))),
      h("td", { class: "actions" }, button(t("tokens.revoke"), revoke(token), "danger")))))
      : h("p", { class: "muted" }, t("tokens.none")),
    data.apps.length ? h("form", { onsubmit: create },
      field(t("tokens.app"), app),
      field(t("tokens.name"), name, t("tokens.name_hint")),
      field(t("tokens.days"), days),
      h("div", { class: "buttons" }, h("button", { type: "submit", class: "primary" }, t("tokens.create")))) : null);
}

show().catch((error) => root.replaceChildren(title(), notice(`${t("error.unexpected")} (${error.message})`)));
