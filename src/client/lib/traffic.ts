import { CAMPAIGN_CODE, type DemoStage, type VisitPage, type VisitDevice, type VisitSource } from "../../shared/traffic";

// Reduce the referrer in the browser. Paths, query strings and unknown domains
// never enter the payload, even if they contain a private invitation link.
export function sourceGroup(referrer: string, origin: string): VisitSource {
  if (!referrer) return "direct";
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return "other";
  }
  if (url.origin === origin) return "internal";
  const host = url.hostname;
  const under = (name: string) => host === name || host.endsWith("." + name);
  if (under("t.co") || under("twitter.com") || under("x.com")) return "x";
  if (under("slack.com") || under("discord.com") || under("discord.gg") ||
      under("teams.microsoft.com") || host === "chat.google.com") return "chat";
  if (/^(www\.)?(google\.com|google\.co\.jp|bing\.com|duckduckgo\.com|yahoo\.co\.jp)$/.test(host) ||
      host === "search.yahoo.co.jp") return "search";
  return "other";
}

export function deviceGroup(agent: string, touchPoints: number): VisitDevice {
  return /Android|Mobile|iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && touchPoints > 1)
    ? "mobile" : "desktop";
}

async function post(data: { event: "view"; page?: VisitPage; device: VisitDevice; source: VisitSource; campaign?: string } |
  { event: DemoStage; id: string }): Promise<string | null> {
  try {
    const response = await fetch("/api/visits", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "origin",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (response.status === 201) {
      const body = await response.json() as { id?: string };
      return body.id ?? null;
    }
  } catch {
    // Network failures must not interrupt a game or cause retries.
  }
  return null;
}

// Kept in memory for this mount only. Retrying or changing packs within one
// view cannot inflate the number of visits that started or finished the demo.
export function beginVisit(page: VisitPage = "home") {
  if (navigator.doNotTrack === "1" || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) {
    return () => {};
  }
  const codes = new URLSearchParams(window.location.search).getAll("via");
  const pending = post({
    event: "view",
    campaign: codes.length === 1 && CAMPAIGN_CODE.test(codes[0]) ? codes[0] : undefined,
    page: page === "home" ? undefined : page,
    device: deviceGroup(navigator.userAgent, navigator.maxTouchPoints),
    source: sourceGroup(document.referrer, window.location.origin),
  });
  let last: DemoStage | null = null;
  return (event: DemoStage) => {
    if (last === "finish" || last === event) return;
    last = event;
    void pending.then(id => id && post({ event, id }));
  };
}
