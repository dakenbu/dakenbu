import { describe, expect, it } from "vitest";
import { buildWebhookPayload, type WebhookEventPayload } from "./webhook";

const event: WebhookEventPayload = {
  type: "personal_best",
  roomName: "テスト部",
  roomUrl: "https://example.com/r/test",
  packTitle: "日常",
  nickname: "部員",
  score: 2436,
  diff: null,
  rankGrade: "A",
  keysPerSec: 4.71,
  accuracy: 92.8,
};

describe("buildWebhookPayload", () => {
  it("keeps the Slack play link without expanding links or media", () => {
    const body = buildWebhookPayload("slack", event);
    expect(body).toMatchObject({ unfurl_links: false, unfurl_media: false });
    expect(JSON.stringify(body)).toContain(`<${event.roomUrl}|プレイする>`);
  });

  it("keeps Discord embeds free of Slack options", () => {
    const body = buildWebhookPayload("discord", event);
    expect(body).toHaveProperty("embeds.0.description", expect.stringContaining(event.roomUrl));
    expect(body).not.toHaveProperty("unfurl_links");
    expect(body).not.toHaveProperty("unfurl_media");
  });
});
