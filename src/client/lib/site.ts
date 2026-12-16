export function siteOrigin(): string {
  if (import.meta.env.APP_URL) return import.meta.env.APP_URL;
  const location = globalThis.location;
  return location?.protocol === "https:" || location?.protocol === "http:" ? location.origin : "";
}

export function officialXAccount(): string | undefined {
  const handle = import.meta.env.VITE_X_ACCOUNT?.trim().replace(/^@/, "");
  return handle && /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : undefined;
}
