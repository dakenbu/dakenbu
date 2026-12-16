import type { ChallengeId } from "../../shared/challenges";

export interface OgpMeta {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
}

export const OPEN_CHALLENGE_OGP: Record<ChallengeId, OgpMeta> = {
  quantum: {
    title: "量子力学タイピング（全200問・公開番付）| 打鍵部",
    description:
      "シュレーディンガー方程式から量子もつれまで60秒チャレンジ。ログイン不要・解説メモ付きで公開ランキングに参加できます。",
    path: "/open/quantum",
    imagePath: "/og-quantum.png?v=2",
    imageAlt: "量子力学タイピング — シュレーディンガー方程式などを60秒で打つ公開タイピング（打鍵部）",
  },
  physics: {
    title: "物理学者なら打てるタイピング（あるある200問・公開番付）| 打鍵部",
    description:
      "「あとは自明である」「摩擦は無視する」など講義・ゼミの物理あるあるを60秒で打鍵。ログイン不要で公開ランキングに参加できます。",
    path: "/open/often",
    imagePath: "/og-often.png?v=2",
    imageAlt: "物理学者なら打てるタイピング — 「あとは自明である」など物理あるあるを60秒で打つ公開タイピング（打鍵部）",
  },
};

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
