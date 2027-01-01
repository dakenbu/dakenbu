import summaries from "virtual:passage-summaries";
import { CHALLENGES, CHALLENGE_IDS } from "./challenges";
import { oguraPracticePaths, publicFixedPages } from "./page-routes";

export const publicPaths = new Set([
  "/", ...publicFixedPages, ...oguraPracticePaths,
  ...CHALLENGE_IDS.map(id => CHALLENGES[id].path),
  ...summaries.map(({ id }) => "/practice/long-text/" + id),
]);

export function canonicalPath(pathname: string): string | null {
  const path = pathname === "/" ? "/" : pathname.replace(/\/$/, "");
  if (path === "/demo") return "/";
  return publicPaths.has(path) ? path : null;
}
