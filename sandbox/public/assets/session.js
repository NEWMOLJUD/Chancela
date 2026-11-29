// For the pages without the panel: the "sign out" button.
document.getElementById("logout")?.addEventListener("click", async () => {
  await fetch("/auth/logout", { method: "POST", headers: { "X-Chancela-Request": "1" } });
  location.href = "/login";
});
