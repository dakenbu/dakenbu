import { afterEach, describe, expect, it, vi } from "vitest";
import { webhookProvider } from "../../shared/types";
import { encryptSecret } from "./crypto";
import { buildTeamsPayload } from "./teams";
import {
  buildWebhookPayload, dispatchRoomWebhook, validateWebhookUrl, type WebhookEventPayload,
} from "./webhook";

const host = "default1234.ab.environment.api.powerplatform.com";
const url = `https://${host}:443/powerautomate/automations/direct/workflows/${"a".repeat(32)}/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=example`;
const room = { roomName: "研究室", roomUrl: "https://example.org/r/test" };
const play = {
  ...room, nickname: "部員", packTitle: "日常", score: 2000,
  rankGrade: "A", keysPerSec: 4, accuracy: 93,
} as const;
const testEvent = { ...room, type: "test" } as const;

describe("Teams Workflows", () => {
  it("recognizes signed triggers without exposing the URL in room details", () => {
    for (const candidate of [url, url.replace(":443", "").replace("/direct/", "/direct/cu/12/")]) {
      const result = validateWebhookUrl(candidate);
      expect(result).toEqual({ valid: true, provider: "teams", urlHint: "Microsoft Teams（Workflows）" });
      expect(webhookProvider(result.provider)).toBe("teams");
    }
  });

  it.each([
    url.replace("https:", "http:"), url.replace(host, host + ".example.org"),
    url.replace(host, "example.org"), url.replace(host, "user@" + host),
    url.replace(":443", ":444"), url.replace("/invoke", "/other"),
    url.replace("&sig=example", ""), url + "&sig=extra", url + "#fragment",
    "https://teams.microsoft.com/l/channel/example",
  ])("rejects non-workflow or malformed URLs (%#)", (candidate) => {
    expect(validateWebhookUrl(candidate).valid).toBe(false);
  });

  const cases: [WebhookEventPayload, string][] = [
    [testEvent, "打鍵部｜接続テスト"],
    [{ ...play, type: "personal_best", diff: 150 }, "+150 pt"],
    [{ ...play, type: "personal_best", diff: null }, "初記録"],
    [{ ...play, type: "every_play" }, "正確率 93%"],
    [{ ...play, type: "new_leader", rankingUrl: room.roomUrl + "/ranking", top3: [play], previousLeader: "前任" }, "前任"],
    [{ ...room, type: "new_pack", packTitle: "英語", wordCount: 12 }, "全12問"],
    [{
      ...room, type: "weekly_digest", roomUrl: room.roomUrl + "/ranking", weekKey: "2026-W50",
      top3: [{ ...play, rank: 1 }], weeklyTotalKeys: 300, weeklyTotalPlays: 2,
      mostActive: { nickname: "部員", playCount: 2 },
      growthMvp: { nickname: "部員", improvement: 20, improvementPct: 1 },
    }, "成長賞"],
  ];
  it.each(cases)("renders a compact Adaptive Card (%#)", (event, expected) => {
    const payload = buildTeamsPayload(event);
    expect(buildWebhookPayload("teams", event)).toEqual(payload);
    expect(payload.type).toBe("message");
    const [attachment] = payload.attachments;
    expect(attachment.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(attachment.content.type).toBe("AdaptiveCard");
    expect(attachment.content.body.every(block => block.type === "TextBlock")).toBe(true);
    expect(attachment.content.body.map(block => block.text).join(" ")).toContain(expected);
    expect(attachment.content.actions[0]).toMatchObject({ type: "Action.OpenUrl", url: event.roomUrl });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([202, 302, 403])("handles HTTP %i without following redirects or logging URLs", async (status) => {
    const encryptionKey = crypto.randomUUID();
    const encryptedUrl = await encryptSecret(url, encryptionKey);
    const values = vi.fn();
    const db = {
      query: { roomWebhooks: { findFirst: async () => ({ encryptedUrl, provider: "teams", enabled: 1 }) } },
      insert: () => ({ values }),
    } as unknown as Parameters<typeof dispatchRoomWebhook>[0]["db"];
    const send = vi.fn(async () => new Response(url, { status }));
    vi.stubGlobal("fetch", send);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await dispatchRoomWebhook({
      db, roomId: "room", encryptionKey, event: testEvent, bypassRateLimit: true,
    });
    expect(send).toHaveBeenCalledWith(url, expect.objectContaining({
      method: "POST", redirect: "manual", body: JSON.stringify(buildTeamsPayload(testEvent)),
    }));
    expect(result.ok).toBe(status === 202);
    expect(values).toHaveBeenCalledTimes(status === 202 ? 1 : 0);
    expect(JSON.stringify(log.mock.calls)).not.toContain("sig=example");
  });
});
