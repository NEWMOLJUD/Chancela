// The profile page: choosing and removing the person's own photo. The picture
// is cut to a square and shrunk here, in the browser, so what travels and is
// stored is always small, whatever the size of the original.

const SIZE = 256;
const box = document.getElementById("photo");
const file = document.getElementById("photo-file");
const message = document.getElementById("photo-message");

function say(text) {
  const notice = document.createElement("p");
  notice.className = "notice error";
  notice.textContent = text;
  message.replaceChildren(notice);
}

/** The centre square of the picture, as a small JPEG. Null if the browser cannot read the file as a picture. */
async function shrink(original) {
  const picture = await createImageBitmap(original).catch(() => null);
  if (!picture) return null;
  const side = Math.min(picture.width, picture.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d");
  // JPEG has no transparency: what was transparent becomes white, not black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, SIZE, SIZE);
  context.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}

async function send(method, body) {
  const response = await fetch("/me/photo", { method, headers: { "X-Chancela-Request": "1" }, body }).catch(() => null);
  if (response?.ok) return location.reload();
  if (response?.status === 401) return void (location.href = "/login");
  const code = response ? (await response.json().catch(() => ({}))).error : null;
  say(code === "photo_invalid" ? box.dataset.invalid : code === "photo_too_large" ? box.dataset.large : box.dataset.failed);
}

document.getElementById("photo-choose").addEventListener("click", () => file.click());

file.addEventListener("change", async () => {
  const chosen = file.files[0];
  file.value = "";
  if (!chosen) return;
  const small = await shrink(chosen);
  if (!small) return say(box.dataset.invalid);
  await send("PUT", small);
});

document.getElementById("photo-remove")?.addEventListener("click", () => {
  if (confirm(box.dataset.confirm)) send("DELETE");
});
