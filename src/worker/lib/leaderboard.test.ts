import { describe, expect, it } from "vitest";
import { initialPackId, packLinks } from "../../shared/pack-links";
import { priorRecords, rankedBests } from "./leaderboard";
import { buildWebhookPayload, type WebhookEventPayload } from "./webhook";

const links = packLinks("https://example.org/r/lab", "pack-2");
const rows = [
  ["a", 1000, 5], ["b", 1000, 2], ["a", 1000, 1], ["c", 500, 4],
  ["d", 1600, 6], ["d", 1900, 0],
].map(([name, score, time]) => ({
  id: String(time), memberId: String(name), nickname: String(name).toUpperCase(),
  score: Number(score), createdAt: Number(time), weekKey: time === 0 ? "past" : "current",
}));

describe("weekly challenge", () => {
  it("ranks one best per member, breaking ties by earliest achievement", () => {
    const weekly = rankedBests(rows, "current");
    expect(weekly.map(r => r.id)).toEqual(["6", "1", "2", "4"]);
    expect(rankedBests(rows)[0].score).toBe(1900);
    expect(priorRecords(rows, "6", "d", "current")).toMatchObject({
      previousLeader: { memberId: "a" }, previousPersonalBest: 1900,
    });
    expect(priorRecords([rows[4]], "6", "d", "current")).toEqual({
      previousLeader: null, previousPersonalBest: null,
    });
  });

  it("preserves the requested pack on both pages and falls back for expired links", () => {
    const packs = [{ id: "first" }, { id: "語彙 +&" }];
    const paths = packLinks("/r/test", packs[1].id);
    for (const path of Object.values(paths)) {
      expect(initialPackId(packs, new URL(path, "https://example.org").search)).toBe(packs[1].id);
    }
    expect(initialPackId(packs, "?packId=removed")).toBe("first");
    expect(initialPackId(packs, "")).toBe("first");
    expect(initialPackId([], "?packId=removed")).toBe("");
  });

  const event: WebhookEventPayload = {
    type: "new_leader", roomName: "研究室", roomUrl: links.play, rankingUrl: links.ranking,
    packTitle: "日常", previousLeader: "A", nickname: "D", score: 1600,
    rankGrade: "A", keysPerSec: 4, accuracy: 95,
    top3: rankedBests(rows, "current").slice(0, 3).map(({ nickname, score }) => ({ nickname, score })),
  };

  it.each(["slack", "discord", "teams", "google_chat"])("shows both destinations and three scores on %s", provider => {
    const body = JSON.stringify(buildWebhookPayload(provider, event));
    for (const text of ["🥇 D　1,600 pt", "🥈 A　1,000 pt", "🥉 B　1,000 pt",
      "60秒で挑戦する", "番付を見る", "/r/lab?packId=pack-2", "/r/lab/ranking?packId=pack-2"]) {
      expect(body).toContain(text);
    }
    expect(body).not.toContain("500 pt");
  });

  it("does not invent runners-up or expand the Slack links", () => {
    const body = buildWebhookPayload("slack", { ...event, previousLeader: null, top3: event.top3.slice(0, 1) });
    expect(body).toMatchObject({ unfurl_links: false, unfurl_media: false });
    expect(JSON.stringify(body)).not.toMatch(/🥈|🥉|王座交代/);
  });
});
