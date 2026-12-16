import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "./crypto";
import { buildGoogleChatPayload } from "./google-chat";
import { buildWebhookPayload, dispatchRoomWebhook, validateWebhookUrl } from "./webhook";

const VALID_URL =
  "https://chat.googleapis.com/v1/spaces/AAAA1234_xyz/messages?key=AIzaSyTestKey123&token=tok_abc_456";

describe("Google Chat Incoming Webhooks", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates official Google Chat webhook URLs and rejects invalid ones", () => {
    expect(validateWebhookUrl(VALID_URL)).toEqual({
      valid: true,
      provider: "google_chat",
      urlHint: "Google Chat（Webhook）",
    });

    // Optional thread parameter is also allowed
    expect(
      validateWebhookUrl(`${VALID_URL}&messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`),
    ).toMatchObject({ valid: true, provider: "google_chat" });

    // Reject missing key or token
    expect(
      validateWebhookUrl("https://chat.googleapis.com/v1/spaces/AAAA1234/messages?key=only"),
    ).toMatchObject({ valid: false });
    expect(
      validateWebhookUrl("https://chat.googleapis.com/v1/spaces/AAAA1234/messages?token=only"),
    ).toMatchObject({ valid: false });

    // Reject duplicate key/token, wrong host, wrong path, http, port, credentials, hash
    expect(validateWebhookUrl(`${VALID_URL}&key=dup`)).toMatchObject({ valid: false });
    expect(
      validateWebhookUrl(
        "https://chat.googleapis.com.evil.com/v1/spaces/AAAA/messages?key=a&token=b",
      ),
    ).toMatchObject({ valid: false });
    expect(
      validateWebhookUrl("https://chat.googleapis.com/v1/spaces/AAAA/members?key=a&token=b"),
    ).toMatchObject({ valid: false });
    expect(
      validateWebhookUrl("http://chat.googleapis.com/v1/spaces/AAAA/messages?key=a&token=b"),
    ).toMatchObject({ valid: false });
    expect(
      validateWebhookUrl("https://chat.googleapis.com:8443/v1/spaces/AAAA/messages?key=a&token=b"),
    ).toMatchObject({ valid: false });
    expect(validateWebhookUrl(`${VALID_URL}#frag`)).toMatchObject({ valid: false });
  });

  it("builds HTML-escaped cardsV2 payloads for all events", () => {
    const payload = buildGoogleChatPayload({
      type: "new_leader",
      rankingUrl: "https://typing.example.org/r/lab/ranking",
      top3: [{ nickname: "<script>太郎</script>", score: 1850 }],
      roomName: "A&B <Lab>",
      roomUrl: "https://typing.example.org/r/lab",
      packTitle: "<b>論文</b>用語",
      nickname: "<script>太郎</script>",
      previousLeader: "花子 & 次郎",
      score: 1850,
      rankGrade: "S",
      keysPerSec: 6.2,
      accuracy: 98.5,
    });

    const card = payload.cardsV2[0].card;
    expect(card.header.title).toBe("王座交代（今週の1位）｜&lt;b&gt;論文&lt;/b&gt;用語");
    expect(card.header.subtitle).toBe("A&amp;B &lt;Lab&gt;");
    const paragraph = card.sections[0].widgets[0].textParagraph?.text ?? "";
    expect(paragraph).toContain("&lt;script&gt;太郎&lt;/script&gt;");
    expect(paragraph).toContain("花子 &amp; 次郎");
    expect(card.sections[0].widgets[1].buttonList?.buttons[0].onClick.openLink.url).toBe(
      "https://typing.example.org/r/lab",
    );

    const digest = buildWebhookPayload("google_chat", {
      type: "weekly_digest",
      roomName: "研究室",
      roomUrl: "https://typing.example.org/r/lab/ranking",
      weekKey: "2026-W50",
      top3: [{ rank: 1, nickname: "たろう", score: 2100, packTitle: "日常" }],
      growthMvp: { nickname: "はなこ", improvement: 320, improvementPct: 24 },
      mostActive: { nickname: "たろう", playCount: 15 },
      weeklyTotalKeys: 12000,
      weeklyTotalPlays: 34,
    }) as ReturnType<typeof buildGoogleChatPayload>;

    expect(digest.cardsV2[0].card.header.title).toContain("2026-W50");
    expect(digest.cardsV2[0].card.sections[0].widgets[1].buttonList?.buttons[0].text).toBe(
      "番付を見る",
    );
  });

  it("dispatches Google Chat webhooks via dispatchRoomWebhook", async () => {
    const key = "test-secret-key-for-google-chat-0123456789";
    const encryptedUrl = await encryptSecret(VALID_URL, key);
    const logs: unknown[] = [];
    const fakeDb = {
      query: {
        roomWebhooks: {
          findFirst: async () => ({
            provider: "google_chat",
            encryptedUrl,
            enabled: 1,
          }),
        },
      },
      insert: () => ({
        values: async (row: unknown) => {
          logs.push(row);
        },
      }),
    } as unknown as Parameters<typeof dispatchRoomWebhook>[0]["db"];

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(JSON.stringify({ name: "spaces/x/messages/1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await dispatchRoomWebhook({
      db: fakeDb,
      encryptionKey: key,
      roomId: "room-1",
      bypassRateLimit: true,
      event: {
        type: "test",
        roomName: "情報科学研",
        roomUrl: "https://typing.example.org/r/lab",
      },
    });

    expect(res).toEqual({ ok: true });
    expect(logs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(VALID_URL);
  });
});
