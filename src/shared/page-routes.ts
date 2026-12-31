// The SPA and the Worker must recognize the same pages. Public courses have
// their own shared catalog in challenges.ts. Only "/" uses the home card.
export const oguraPath = "/practice/hyakunin-isshu";
export const oguraStoryPath = `${oguraPath}/17`;
export const karutaPath = "/karuta";

export const publicFixedPages = [
  "/training", "/practice", "/practice/long-text", oguraPath, oguraStoryPath, "/practice/endurance", "/practice/overtime", karutaPath,
  "/guide/romaji", "/guide/start", "/guide/room", "/guide/teams", "/guide/google-chat", "/docs/api",
  "/about", "/terms", "/privacy",
] as const;

export const fixedPages = [
  ...publicFixedPages, "/demo", "/login", "/verify-email", "/dashboard", "/live",
  "/dashboard/tournaments", "/tournaments/join",
] as const;

export const roomSections = ["", "live", "ranking", "training"] as const;
export type FixedPage = typeof fixedPages[number];
export type RoomSection = typeof roomSections[number];

export function matchPage(pathname: string) {
  const path = pathname.replace(/\/$/, "") || "/";
  if (path === "/") return { page: "/", path } as const;
  const fixed = fixedPages.find(candidate => candidate === path);
  if (fixed) return { page: fixed, path } as const;

  const room = path.match(/^\/r\/([a-zA-Z0-9_-]+)(?:\/([^/]+))?$/);
  if (room) {
    const section = roomSections.find(candidate => candidate === (room[2] ?? ""));
    if (section !== undefined) return { page: "room", path, slug: room[1], section } as const;
  }
  const admin = path.match(/^\/dashboard\/rooms\/([a-zA-Z0-9_-]+)$/);
  if (admin) return { page: "settings", path, roomId: admin[1] } as const;
  // Broken private links need the same non-identifying card and headers.
  if (path.startsWith("/dashboard/tournaments/")) {
    const id = path.match(/^\/dashboard\/tournaments\/([0-9a-f-]{36})$/)?.[1];
    return { page: "tournament", path, id } as const;
  }
  if (path.startsWith("/tournaments/join/")) return { page: "invalid-tournament-invite", path } as const;
  const passage = path.match(/^\/practice\/long-text\/([^/]+)$/);
  if (passage) return { page: "passage", path, id: passage[1] } as const;

  // A broken invitation still needs the private response headers and error screen.
  if (path.startsWith("/live/")) {
    const invite = path.match(/^\/live\/([a-zA-Z0-9_-]{22})$/)?.[1];
    return { page: "invite", path, invite } as const;
  }
  return null;
}

export type PageRoute = NonNullable<ReturnType<typeof matchPage>>;
