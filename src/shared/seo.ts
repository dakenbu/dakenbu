/// <reference types="vite/client" />
import { CHALLENGES, CHALLENGE_IDS } from "./challenges";
import { oguraPracticePaths, publicFixedPages } from "./page-routes";

// Use filenames only. Eager imports would pull the lazy reader's JSON into the entry chunk.
const manuscripts = Object.keys(import.meta.glob("../../data/practice/*.json"));

export const publicPaths = new Set([
  "/", ...publicFixedPages, ...oguraPracticePaths,
  ...CHALLENGE_IDS.map(id => CHALLENGES[id].path),
  ...manuscripts.map(file => "/practice/long-text/" + file.slice(file.lastIndexOf("/") + 1, -5)),
]);

export function canonicalPath(pathname: string): string | null {
  const path = pathname === "/" ? "/" : pathname.replace(/\/$/, "");
  if (path === "/demo") return "/";
  return publicPaths.has(path) ? path : null;
}
