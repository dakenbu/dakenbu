import { mapChallenges } from "../../shared/challenges";
import { trainingTitle } from "../../shared/training-page";

export interface OgpMeta {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
}

export const TRAINING_OGP: OgpMeta = {
  title: trainingTitle,
  description: "F と J に指を置くところから始めるタイピング練習。指の動きを見ながら、時間制限なしで自分のペースで進めます。",
  path: "/training",
  imagePath: "/og-image.png?v=3",
  imageAlt: "打鍵部",
};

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
    return html.replace(pattern, `$1${safeVal}$2`);
  }
  const reversePattern = new RegExp(
    `(<meta\\s+[^>]*content=")[^"]*("[^>]*${attr}="${escapedKey}"[^>]*>)`,
    "i",
  );
  if (reversePattern.test(html)) {
    return html.replace(reversePattern, `$1${safeVal}$2`);
  }
  return html.replace(
    "</head>",
    `    <meta ${attr}="${key}" content="${safeVal}" />\n  </head>`,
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

  let out = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(meta.title)}</title>`);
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
