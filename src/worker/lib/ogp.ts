/// <reference types="vite/client" />
import { guides, oguraMeta, pageCards, roomCards, searchDescription } from "../../shared/search-copy";
import cards from "./page-cards.json";
import { challengeForPath, mapChallenges } from "../../shared/challenges";
import { matchPage } from "../../shared/page-routes";
import { trainingTitle } from "../../shared/training-page";

export interface OgpMeta {
  heading: string;
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
}

type Card = keyof typeof cards;

// Import only published titles, keeping manuscript text out of the Worker.
const passageTitles = import.meta.glob<string>("../../../data/practice/*.json", {
  eager: true, import: "title",
});

function pageMeta(path: string, card: Card): OgpMeta {
  const [label, description, imageVersion] = cards[card];
  const version = imageVersion ? `?v=${imageVersion}` : "";
  return {
    path, description, heading: label,
    title: card === "training" ? trainingTitle : label + "｜打鍵部",
    imagePath: `/og-${card}.png${version}`,
    imageAlt: label + "｜打鍵部",
  };
}

export function pageOgp(pathname: string): OgpMeta | null {
  const topic = challengeForPath(pathname);
  if (topic) return OPEN_CHALLENGE_OGP[topic];
  const route = matchPage(pathname);
  if (!route || route.page === "/") return null;
  const { page, path } = route;

  // Never look up private room data. An invite ID can grant entry, so omit it even from og:url.
  if (page === "invite") return pageMeta("/live", pageCards["/live"]);
  if (page === "tournament") return pageMeta("/dashboard/tournaments", "tournaments");
  if (page === "invalid-tournament-invite") return pageMeta("/tournaments/join", "tournament-join");
  if (page === "settings") return pageMeta(path, "settings");
  if (page === "room") return pageMeta(path, roomCards[route.section]);
  if (page === "ogura-practice") return oguraMeta(path, route.target);

  if (page === "passage") {
    const title = passageTitles[`../../../data/practice/${route.id}.json`];
    if (!title) return null;
    return {
      ...pageMeta(path, "long-text"),
      heading: title,
      title: `${title}｜長文打ち｜打鍵部`,
      description: `「${title}」を自分のペースで最後まで打つタイピング練習です。`,
    };
  }

  const meta = pageMeta(path, pageCards[page]);
  if (page === "/guide/start" || page === "/guide/room") {
    meta.heading = guides[page][0];
    meta.title = meta.heading + "｜打鍵部";
    meta.description = page === "/guide/start"
      ? "ルームでの練習例、メンバーの招待方法、無料で使える範囲、番付の公開範囲を紹介します。"
      : "ルームの作成と招待、通知設定、専用の問題集の作り方、合言葉の変更手順を紹介します。";
  }
  return meta;
}

export const OPEN_CHALLENGE_OGP = mapChallenges((_, course): OgpMeta => ({
  heading: course.title,
  title: `${course.title}（${course.og.countPrefix ?? "全"}${course.wordCount}問・公開番付）| 打鍵部`,
  description: course.og.description,
  path: course.path,
  imagePath: course.og.imagePath,
  imageAlt: course.og.imageAlt,
}));

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function rewriteSearch(html: string, title: string, description: string) {
  const out = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);
  return replaceMetaContent(out, "name", "description", description);
}

function replaceMetaContent(
  html: string,
  attr: "name" | "property",
  key: string,
  value: string,
): string {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const safeVal = escapeHtml(value);
  const pattern = new RegExp(
    `(<meta\\s+[^>]*${attr}="${escapedKey}"[^>]*content=")[^"]*("[^>]*>)`,
    "i",
  );
  if (pattern.test(html)) {
    return html.replace(pattern, (_, before, after) => before + safeVal + after);
  }
  const reversePattern = new RegExp(
    `(<meta\\s+[^>]*content=")[^"]*("[^>]*${attr}="${escapedKey}"[^>]*>)`,
    "i",
  );
  if (reversePattern.test(html)) {
    return html.replace(reversePattern, (_, before, after) => before + safeVal + after);
  }
  return html.replace(
    "</head>",
    () => `    <meta ${attr}="${key}" content="${safeVal}" />\n  </head>`,
  );
}

export function rewriteHomeOgp(html: string, origin: string) {
  const out = replaceMetaContent(html, "property", "og:url", origin + "/");
  return out.replace(/(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*(\/og-image\.png[^"]*)"/g,
    (_, before, image) => before + escapeHtml(origin) + image + '"');
}

export function rewriteSeo(html: string, origin: string, path: string | null, manageReferrer: boolean) {
  // History can return to an invitation before the entry script runs.
  if (manageReferrer) {
    html = html.replace(/<meta charset="UTF-8"[^>]*>/i, '$&\n    <meta name="referrer" content="no-referrer" />');
  }
  const tag = path ? `<link rel="canonical" href="${escapeHtml(origin + path)}" />`
    : '<meta name="robots" content="noindex" />';
  // Keep the configured origin available even when the first page has no canonical.
  return html.replace("<head>", () => `<head data-origin="${escapeHtml(origin)}">`)
    .replace("</head>", () => `  ${tag}\n  </head>`);
}

/**
 * Rewrites <title>, description, Open Graph, and Twitter/X Card tags in the SPA HTML shell
 * so social crawlers (X, Slack, Discord, etc.) render route-specific preview cards.
 */
export function rewriteHtmlOgp(html: string, meta: OgpMeta, appUrl: string): string {
  const baseUrl = appUrl.replace(/\/+$/, "");
  const canonicalUrl = `${baseUrl}${meta.path}`;
  const imageUrl = `${baseUrl}${meta.imagePath}`;

  let out = rewriteSearch(html, meta.title, searchDescription(meta.path, meta.heading));
  out = replaceMetaContent(out, "property", "og:title", meta.title);
  out = replaceMetaContent(out, "property", "og:description", meta.description);
  out = replaceMetaContent(out, "property", "og:url", canonicalUrl);
  out = replaceMetaContent(out, "property", "og:image", imageUrl);
  out = replaceMetaContent(out, "property", "og:image:alt", meta.imageAlt);
  out = replaceMetaContent(out, "name", "twitter:card", "summary_large_image");
  out = replaceMetaContent(out, "name", "twitter:title", meta.title);
  out = replaceMetaContent(out, "name", "twitter:description", meta.description);
  out = replaceMetaContent(out, "name", "twitter:image", imageUrl);
  out = replaceMetaContent(out, "name", "twitter:image:alt", meta.imageAlt);
  return out;
}
