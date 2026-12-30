import summaries from "virtual:passage-summaries";
import { searchDescription } from "../../shared/search-copy";
import { canonicalPath } from "../../shared/seo";

export function updateSeo(pathname: string) {
  const head = document.head;
  const path = canonicalPath(pathname);
  const passage = path?.startsWith("/practice/long-text/")
    ? summaries.find(item => path === "/practice/long-text/" + item.id) : undefined;
  const description = searchDescription(pathname, passage?.title);
  const current = head.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (description) {
    const meta = current ?? document.createElement("meta");
    meta.name = "description";
    meta.content = description;
    if (!current) head.append(meta);
  } else {
    current?.remove();
  }
  const canonical = head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  const robots = head.querySelector<HTMLMetaElement>('meta[name="robots"]');
  if (path) {
    robots?.remove();
    const link = canonical ?? document.createElement("link");
    link.rel = "canonical";
    link.href = (head.dataset.origin || location.origin) + path;
    if (!canonical) head.append(link);
  } else {
    canonical?.remove();
    const meta = robots ?? document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    if (!robots) head.append(meta);
  }
}
