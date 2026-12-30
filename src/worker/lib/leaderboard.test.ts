import { describe, expect, it } from "vitest";
import { initialPackId, packLinks } from "../../shared/pack-links";
import { toRankingEntries } from "./leaderboard";
import { buildWebhookPayload, type WebhookEventPayload } from "./webhook";

const links = packLinks("https://example.org/r/lab", "pack-2");

describe("weekly challenge", () => {
  it("keeps the database order and omits internal fields from in-app rankings", () => {
    const base = { keysPerSec: 2, accuracy: 97, completedWords: 13 };
    const row = (memberId: string, score: number, createdAt: number) => ({
      ...base, id: "score-" + memberId, weekKey: "current", memberId, nickname: memberId.toUpperCase(),
      score, createdAt,
    });
    // Neither the full list nor the three tied entries are in time or member ID order.
    const scores = [
      row("c", 900, 2), row("b", 1000, 1), row("a", 1000, 0), row("e", 1000, 3), row("d", 800, 4),
    ];
    expect(toRankingEntries(scores)).toStrictEqual([
      { ...base, rank: 1, memberId: "c", nickname: "C", score: 900, rankGrade: "C", achievedAt: 2 },
      { ...base, rank: 2, memberId: "b", nickname: "B", score: 1000, rankGrade: "C", achievedAt: 1 },
      { ...base, rank: 3, memberId: "a", nickname: "A", score: 1000, rankGrade: "C", achievedAt: 0 },
      { ...base, rank: 4, memberId: "e", nickname: "E", score: 1000, rankGrade: "C", achievedAt: 3 },
      { ...base, rank: 5, memberId: "d", nickname: "D", score: 800, rankGrade: "D", achievedAt: 4 },
    ]);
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
    top3: [{ nickname: "D", score: 1600 }, { nickname: "A", score: 1000 }, { nickname: "B", score: 1000 }],
  };

  it.each(["slack", "discord", "teams", "google_chat"])("shows both destinations and three scores on %s", provider => {
    const body = JSON.stringify(buildWebhookPayload(provider, event));
    for (const text of ["🥇 D　1,600 pt", "🥈 A　1,000 pt", "🥉 B　1,000 pt",
      "60秒で挑戦する", "番付を見る", "/r/lab?packId=pack-2", "/r/lab/ranking?packId=pack-2"]) {
      expect(body).toContain(text);
    }
  });

  it("does not invent runners-up or expand the Slack links", () => {
    const body = buildWebhookPayload("slack", { ...event, previousLeader: null, top3: event.top3.slice(0, 1) });
    expect(body).toMatchObject({ unfurl_links: false, unfurl_media: false });
    expect(JSON.stringify(body)).not.toMatch(/🥈|🥉|王座交代/);
  });
});
