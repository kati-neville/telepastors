export function buildProfilePhotoFilename(name: string, photoUrl: string) {
  const safeName =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "profile-photo";

  const path = photoUrl.split("?")[0] ?? "";
  const extensionMatch = path.match(/\.(jpe?g|png|webp)$/i);
  const extension =
    extensionMatch?.[1]?.toLowerCase().replace("jpeg", "jpg") ?? "jpg";

  return `${safeName}.${extension}`;
}

export async function downloadProfilePhoto(photoUrl: string, name: string) {
  const response = await fetch(photoUrl);
  if (!response.ok) {
    throw new Error("Unable to download photo.");
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = buildProfilePhotoFilename(name, photoUrl);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
