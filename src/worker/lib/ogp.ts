/// <reference types="vite/client" />
import cards from "./page-cards.json";
import { challengeForPath, mapChallenges } from "../../shared/challenges";
import { trainingTitle } from "../../shared/training-page";

export interface OgpMeta {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
}

type Card = keyof typeof cards;

export const pageCards = new Map<string, Card>([
  ["/demo", "demo"],
  ["/training", "training"],
  ["/practice", "practice"],
  ["/practice/long-text", "long-text"],
  ["/practice/endurance", "endurance"],
  ["/practice/overtime", "overtime"],
  ["/guide/start", "room"],
  ["/guide/room", "settings"],
  ["/guide/teams", "teams"],
  ["/guide/google-chat", "google-chat"],
  ["/docs/api", "ranking-api"],
  ["/about", "about"],
  ["/terms", "terms"],
  ["/privacy", "privacy"],
  ["/login", "login"],
  ["/verify-email", "verify-email"],
  ["/dashboard", "dashboard"],
]);

const roomCards = new Map<string, Card>([
  ["", "room"],
  ["live", "live"],
  ["ranking", "ranking"],
  ["training", "training"],
]);

// Import only published titles, keeping manuscript text out of the Worker.
const passageTitles = import.meta.glob<string>("../../../data/practice/*.json", {
  eager: true, import: "title",
});

function pageMeta(path: string, card: Card): OgpMeta {
  const [label, description] = cards[card];
  return {
    path, description,
    title: card === "training" ? trainingTitle : label + "｜打鍵部",
    imagePath: `/og-${card}.png`,
    imageAlt: label + "｜打鍵部",
  };
}

export function pageOgp(pathname: string): OgpMeta | null {
  const topic = challengeForPath(pathname);
  if (topic) return OPEN_CHALLENGE_OGP[topic];
  const path = pathname.replace(/\/$/, "");
  const card = pageCards.get(path);
  if (card) {
    const meta = pageMeta(path, card);
    if (path === "/guide/start") {
      meta.title = "研究室・チームで打鍵部を始める｜打鍵部";
      meta.description = "ルームでの練習例、メンバーの招待方法、無料で使える範囲、番付の公開範囲を紹介します。";
    } else if (path === "/guide/room") {
      meta.title = "ルーム設定ガイド｜打鍵部";
      meta.description = "ルームの作成と招待、通知設定、専用の問題集の作り方、合言葉の変更手順を紹介します。";
    }
    return meta;
  }

  const passage = path.match(/^\/practice\/long-text\/([^/]+)$/);
  if (passage) {
    const title = passageTitles[`../../../data/practice/${passage[1]}.json`];
    if (!title) return null;
    return {
      ...pageMeta(path, "long-text"),
      title: `${title}｜長文打ち｜打鍵部`,
      description: `「${title}」を自分のペースで最後まで打つタイピング練習です。`,
    };
  }

  // Never look up private room data or include query parameters in previews.
  if (/^\/dashboard\/rooms\/[a-zA-Z0-9_-]+$/.test(path)) return pageMeta(path, "settings");
  // A temporary invite ID can grant entry. Keep it out of og:url as well.
  if (path === "/live" || path.startsWith("/live/")) return pageMeta("/live", "temporary-live");
  const room = path.match(/^\/r\/[a-zA-Z0-9_-]+(?:\/([^/]+))?$/);
  const roomCard = room && roomCards.get(room[1] ?? "");
  return roomCard ? pageMeta(path, roomCard) : null;
}

export const OPEN_CHALLENGE_OGP = mapChallenges((_, course): OgpMeta => ({
  title: `${course.title}（${course.og?.countPrefix ?? "全"}${course.wordCount}問・公開番付）| 打鍵部`,
  description: course.og?.description ?? course.intro,
  path: course.path,
  imagePath: course.og?.imagePath ?? "/og-image.png?v=3",
  imageAlt: course.og?.imageAlt ?? "打鍵部",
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
