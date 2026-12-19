import { describe, expect, it } from "vitest";
import { buildWebhookPayload, validateWebhookUrl, type WebhookEventPayload } from "./webhook";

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
  it.each(["slack", "discord", "teams", "google_chat"])("links a %s grade notice to room practice", provider => {
    const roomUrl = event.roomUrl + "/training";
    const body = JSON.stringify(buildWebhookPayload(provider, {
      type: "training_pass", roomName: event.roomName, roomUrl, nickname: event.nickname, grade: 3,
    }));
    expect(body).toContain(event.roomName);
    expect(body).toContain(event.nickname);
    expect(body).toContain("3級に合格");
    expect(body).toContain("基礎練習を開く");
    expect(body).toContain(roomUrl);
    expect(body).not.toMatch(/番付|スコア|ミス|ガイド|正確率|打\/秒/);
    const dan = JSON.stringify(buildWebhookPayload(provider, {
      type: "training_pass", roomName: event.roomName, roomUrl, nickname: event.nickname, dan: 5,
    }));
    expect(dan).toContain("五段に合格しました");
    expect(dan).toContain(roomUrl);
    expect(dan).not.toMatch(/級|undefined|ガイド|正確率|打\/秒/);
  });

  it("keeps the Slack play link without expanding links or media", () => {
    const body = buildWebhookPayload("slack", event);
    expect(body).toMatchObject({ unfurl_links: false, unfurl_media: false });
    expect(JSON.stringify(body)).toContain(`<${event.roomUrl}|プレイする>`);
  });

  it("escapes Slack mrkdwn mentions and links in user-controlled fields", () => {
    const body = buildWebhookPayload("slack", {
      ...event,
      nickname: "<!channel> <https://evil.example|click> & test",
      packTitle: "<!here> パック",
    });
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("<!channel>");
    expect(raw).not.toContain("<!here>");
    expect(raw).not.toContain("<https://evil.example|click>");
    expect(raw).toContain("&lt;!channel&gt;");
    expect(raw).toContain("&lt;https://evil.example|click&gt;");
    expect(raw).toContain(`<${event.roomUrl}|プレイする>`);
  });

  it("keeps Discord embeds free of Slack options and disables mentions", () => {
    const body = buildWebhookPayload("discord", {
      ...event,
      nickname: "@everyone [click](https://evil.example)",
    });
    expect(body).toMatchObject({ allowed_mentions: { parse: [] } });
    expect(body).toHaveProperty("embeds.0.description", expect.stringContaining(event.roomUrl));
    expect(body).toHaveProperty(
      "embeds.0.description",
      expect.stringContaining("\\[click\\](https://evil.example)"),
    );
    expect(body).not.toHaveProperty("unfurl_links");
    expect(body).not.toHaveProperty("unfurl_media");
  });
});

describe("validateWebhookUrl (Slack & Discord strictness)", () => {
  it("accepts valid Slack and Discord webhook URLs", () => {
    expect(
      validateWebhookUrl("https://hooks.slack.com/services/T01234567/B01234567/abcdefghijklmnop"),
    ).toMatchObject({ valid: true, provider: "slack" });

    expect(
      validateWebhookUrl("https://discord.com/api/webhooks/123456789012345678/abcDEF_12345-xyz"),
    ).toMatchObject({ valid: true, provider: "discord" });

    expect(
      validateWebhookUrl(
        "https://discord.com/api/webhooks/123456789012345678/abcDEF_12345-xyz?thread_id=987654321",
      ),
    ).toMatchObject({ valid: true, provider: "discord" });
  });

  it.each([
    "http://hooks.slack.com/services/T01234567/B01234567/abcdefghijklmnop",
    "https://hooks.slack.com:8443/services/T01234567/B01234567/abcdefghijklmnop",
    "https://hooks.slack.com/services/T01234567/B01234567/abcdefghijklmnop?foo=bar",
    "https://hooks.slack.com/services/T01234567/../../admin",
    "https://hooks.slack.com.evil.example/services/T01234567/B01234567/abcdefghijklmnop",
    "https://discord.com/api/webhooks/notanumber/abcDEF_12345-xyz",
    "https://discord.com/api/webhooks/123456789012345678/abcDEF_12345-xyz?wait=true",
    "https://discord.com/api/webhooks/123456789012345678/abcDEF_12345-xyz#frag",
    "https://user:pass@discord.com/api/webhooks/123456789012345678/abcDEF_12345-xyz",
  ])("rejects malformed or unsafe URL: %s", (candidate) => {
    expect(validateWebhookUrl(candidate).valid).toBe(false);
  });
});
