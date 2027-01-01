import summaries from "virtual:passage-summaries";
import { matchPage, oguraPath, oguraStoryPath } from "../../shared/page-routes";
import { oguraMeta, searchDescription } from "../../shared/search-copy";
import { canonicalPath } from "../../shared/seo";

export function updateSeo(pathname: string) {
  const head = document.head;
  const path = canonicalPath(pathname);
  const origin = head.dataset.origin || location.origin;
  const route = matchPage(pathname);
  if (route?.page === "ogura-practice" || route?.page === oguraPath || route?.page === oguraStoryPath) {
    const card = oguraMeta(route.path, route.page === "ogura-practice" ? route.target : undefined);
    document.title = card.title;
    const set = (attr: "name" | "property", key: string, value: string) => {
      const tag = head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`) ?? document.createElement("meta");
      tag.setAttribute(attr, key);
      tag.content = value;
      if (!tag.parentNode) head.append(tag);
    };
    set("property", "og:url", origin + card.path);
    set("name", "twitter:card", "summary_large_image");
    for (const [key, value] of Object.entries({
      title: card.title, description: card.description, image: origin + card.imagePath, "image:alt": card.imageAlt,
    })) {
      set("property", "og:" + key, value);
      set("name", "twitter:" + key, value);
    }
  }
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
    link.href = origin + path;
    if (!canonical) head.append(link);
  } else {
    canonical?.remove();
    const meta = robots ?? document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    if (!robots) head.append(meta);
  }
}
