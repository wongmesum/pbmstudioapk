export const DEFAULT_STUDIO_URL = "https://studio.bangalimin.com/bangalimin/";
export const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;

export function normalizeStudioUrl(input: string): string {
  const url = new URL(input.trim());
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "Gunakan alamat HTTPS tanpa nama pengguna atau sandi di URL.",
    );
  }
  if (url.search || url.hash) {
    throw new Error("Isi alamat halaman studio tanpa query atau fragmen.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  return url.toString();
}

export function isStudioOrigin(candidate: string, studioUrl: string): boolean {
  try {
    const target = new URL(candidate);
    return (
      target.protocol === "https:" &&
      target.origin === new URL(studioUrl).origin
    );
  } catch {
    return false;
  }
}

export function isExternalLink(url: string): boolean {
  try {
    return ["https:", "mailto:", "tel:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function safeFilename(input: string): string {
  const filename =
    input
      .split(/[\\/]/)
      .pop()
      ?.replace(/[<>:"|?*\x00-\x1f]/g, "_") || "hasil-studio.bin";
  return filename.slice(0, 120).replace(/^\.+/, "_");
}

export type DownloadPayload = {
  type: "download";
  filename: string;
  mime: string;
  base64: string;
};
export function parseDownloadPayload(raw: string): DownloadPayload {
  if (raw.length > Math.ceil(MAX_DOWNLOAD_BYTES / 3) * 4 + 2048) {
    throw new Error(
      "Unduhan melebihi batas 32 MB. Gunakan browser untuk berkas besar.",
    );
  }
  const data = JSON.parse(raw);
  if (
    data.type !== "download" ||
    typeof data.base64 !== "string" ||
    !data.base64.length ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data.base64) ||
    data.base64.length % 4 !== 0 ||
    typeof data.filename !== "string" ||
    typeof data.mime !== "string"
  ) {
    throw new Error("Data unduhan tidak valid.");
  }
  const padding = data.base64.endsWith("==")
    ? 2
    : data.base64.endsWith("=")
      ? 1
      : 0;
  if ((data.base64.length * 3) / 4 - padding > MAX_DOWNLOAD_BYTES) {
    throw new Error(
      "Unduhan melebihi batas 32 MB. Gunakan browser untuk berkas besar.",
    );
  }
  return {
    type: "download",
    filename: safeFilename(data.filename),
    mime: /^[\w.+-]+\/[\w.+-]+$/.test(data.mime)
      ? data.mime
      : "application/octet-stream",
    base64: data.base64,
  };
}
