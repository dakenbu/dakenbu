import { publicPaths } from "../../shared/seo";

export function robotsTxt(origin: string) {
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`, {
    headers: { "Content-Type": "text/plain; charset=UTF-8" },
  });
}

export function sitemapXml(origin: string) {
  const urls = Array.from(publicPaths, path => `  <url><loc>${origin}${path}</loc></url>`);
  return new Response([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls, "</urlset>", "",
  ].join("\n"), { headers: { "Content-Type": "application/xml; charset=UTF-8" } });
}
