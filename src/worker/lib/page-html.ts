import { CHALLENGES, CHALLENGE_IDS } from "../../shared/challenges";
import { karutaPath, oguraAllPath, oguraPath, oguraPracticePath, oguraStoryPath } from "../../shared/page-routes";
import { homeQuestion, searchDescription } from "../../shared/search-copy";
import { publicPaths } from "../../shared/seo";
import { escapeHtml, pageOgp, type OgpMeta } from "./ogp";

const courses = CHALLENGE_IDS.map(id => CHALLENGES[id].path);
const library = "/practice/long-text";

function related(path: string) {
  switch (path) {
    case "/": return ["/training", "/practice", karutaPath, ...courses, "/guide/start", "/guide/room", "/about"];
    case "/training": return ["/guide/romaji", "/practice"];
    case "/practice": return [library, oguraPath, "/practice/endurance", "/practice/overtime"];
    case oguraPath: return ["/practice", oguraStoryPath, oguraAllPath, karutaPath, library];
    case oguraStoryPath: return [oguraPath];
    case karutaPath: return [oguraPath];
    case library: return ["/practice", ...Array.from(publicPaths).filter(p => p.startsWith(library + "/"))];
    case "/guide/start": return ["/guide/room", "/about"];
    case "/guide/room": return ["/guide/start", "/guide/teams", "/guide/google-chat", "/docs/api"];
    case "/about": return ["/guide/start", "/training", "/practice", "/terms", "/privacy"];
    case "/terms": return ["/privacy", "/about"];
    case "/privacy": return ["/terms", "/about"];
    case "/guide/romaji": return ["/training", "/practice"];
    default:
      if (path === oguraPracticePath(17)) return [oguraPath, oguraStoryPath];
      if (path.startsWith(oguraPath + "/")) return [oguraPath];
      if (path.startsWith(library + "/")) return [library, "/practice"];
      if (path.startsWith("/practice/")) return ["/practice", library];
      if (path.startsWith("/open/")) return [...courses.filter(p => p !== path), "/practice"];
      return ["/guide/room", "/guide/start"];
  }
}

// React replaces the contents of #root on its first render, including this navigation.
export function pageHtml(path: string, meta: OgpMeta | null) {
  if (!publicPaths.has(path)) return "";
  const home = path === "/";
  if (!home && meta?.path !== path) return "";
  const heading = home ? homeQuestion : meta!.heading;
  const description = searchDescription(path, meta?.heading);
  const headingHtml = typeof heading === "string" ? escapeHtml(heading)
    : heading.map(part => `<span>${escapeHtml(part)}</span>`).join("");
  const links = related(path).map(href => {
    const target = pageOgp(href);
    return target && publicPaths.has(href)
      ? `<li><a href="${escapeHtml(href)}">${escapeHtml(target.heading)}</a></li>` : "";
  });
  if (!home) links.push('<li><a href="/">打鍵部トップへ</a></li>');
  return `<main class="page-intro"><h1>${headingHtml}</h1><p>${escapeHtml(description)}</p><nav aria-label="関連ページ"><ul>${links.join("")}</ul></nav></main>`;
}

export const notFoundHtml = `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>ページが見つかりません｜打鍵部</title>
<style>
body { background: #F7F6F0; color: #202622; font-family: sans-serif; line-height: 1.8 }
main { max-width: 36rem; margin: 10vh auto; padding: 0 1rem }
strong, a { color: #176448 }
h1 { font-size: 1.5rem; line-height: 1.4; text-wrap: balance }
</style></head>
<body><main><strong>打鍵部</strong><h1>ページが見つかりません</h1>
<p>ページが移動したか、アドレスが間違っている可能性があります。打鍵部のトップからお探しください。</p>
<a href="/">トップへ戻る</a></main></body></html>`;
