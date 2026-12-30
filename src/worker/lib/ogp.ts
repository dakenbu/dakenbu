/// <reference types="vite/client" />
import cards from "./page-cards.json";
import { challengeForPath, mapChallenges } from "../../shared/challenges";
import { type FixedPage, matchPage, type RoomSection } from "../../shared/page-routes";
import { trainingTitle } from "../../shared/training-page";

export interface OgpMeta {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
}

type Card = keyof typeof cards;

const pageCards = {
  "/demo": "demo",
  "/training": "training",
  "/practice": "practice",
  "/practice/long-text": "long-text",
  "/practice/endurance": "endurance",
  "/practice/overtime": "overtime",
  "/guide/romaji": "romaji",
  "/guide/start": "room",
  "/guide/room": "settings",
  "/guide/teams": "teams",
  "/guide/google-chat": "google-chat",
  "/docs/api": "ranking-api",
  "/about": "about",
  "/terms": "terms",
  "/privacy": "privacy",
  "/login": "login",
  "/verify-email": "verify-email",
  "/dashboard": "dashboard",
  "/dashboard/tournaments": "tournaments",
  "/tournaments/join": "tournament-join",
  "/live": "temporary-live",
} satisfies Record<FixedPage, Card>;

const roomCards = {
  "": "room",
  live: "live",
  ranking: "ranking",
  training: "training",
} satisfies Record<RoomSection, Card>;

// Import only published titles, keeping manuscript text out of the Worker.
const passageTitles = import.meta.glob<string>("../../../data/practice/*.json", {
  eager: true, import: "title",
});

function pageMeta(path: string, card: Card): OgpMeta {
  const [label, description, imageVersion] = cards[card];
  const version = imageVersion ? `?v=${imageVersion}` : "";
  return {
    path, description,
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

  if (page === "passage") {
    const title = passageTitles[`../../../data/practice/${route.id}.json`];
    if (!title) return null;
    return {
      ...pageMeta(path, "long-text"),
      title: `${title}｜長文打ち｜打鍵部`,
      description: `「${title}」を自分のペースで最後まで打つタイピング練習です。`,
    };
  }

  const meta = pageMeta(path, pageCards[page]);
  if (page === "/guide/start") {
    meta.title = "研究室・チームで打鍵部を始める｜打鍵部";
    meta.description = "ルームでの練習例、メンバーの招待方法、無料で使える範囲、番付の公開範囲を紹介します。";
  } else if (page === "/guide/room") {
    meta.title = "ルーム設定ガイド｜打鍵部";
    meta.description = "ルームの作成と招待、通知設定、専用の問題集の作り方、合言葉の変更手順を紹介します。";
  }
  return meta;
}

export const OPEN_CHALLENGE_OGP = mapChallenges((_, course): OgpMeta => ({
  title: `${course.title}（${course.og.countPrefix ?? "全"}${course.wordCount}問・公開番付）| 打鍵部`,
  description: course.og.description,
  path: course.path,
  imagePath: course.og.imagePath,
  imageAlt: course.og.imageAlt,
}));

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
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

export function rewriteSeo(html: string, origin: string, path: string | null) {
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

  let out = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(meta.title)}</title>`);
  out = replaceMetaContent(out, "name", "description", meta.description);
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
