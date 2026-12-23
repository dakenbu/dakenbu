export function siteOrigin(): string {
  if (import.meta.env.APP_URL) return import.meta.env.APP_URL;
  const location = globalThis.location;
  return location?.protocol === "https:" || location?.protocol === "http:" ? location.origin : "";
}

// An official build may also be served on a preview or a mirror.
// Do not direct another site's personal data requests to the official inbox.
export function isOfficialSite(): boolean {
  const official = "https://dakenbu.com";
  return siteOrigin() === official && globalThis.location?.origin === official;
}

export function contactPageUrl(): string | undefined {
  const value = import.meta.env.VITE_CONTACT_URL?.trim();
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // Invalid links use the same guidance as an unconfigured site.
  }
}

export function officialXAccount(): string | undefined {
  const handle = import.meta.env.VITE_X_ACCOUNT?.trim().replace(/^@/, "");
  return handle && /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : undefined;
}
