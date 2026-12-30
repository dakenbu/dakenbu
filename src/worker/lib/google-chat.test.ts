import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "./crypto";
import { buildGoogleChatPayload } from "./google-chat";
import { buildWebhookPayload, dispatchRoomWebhook, validateWebhookUrl, type WebhookEventPayload } from "./webhook";

const VALID_URL =
  "https://chat.googleapis.com/v1/spaces/AAAA1234_xyz/messages?key=AIzaSyTestKey123&token=tok_abc_456";

describe("Google Chat Incoming Webhooks", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(globalThis.fetch).toBe(originalFetch);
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
    expect(validateWebhookUrl(`${VALID_URL}&token=dup`)).toMatchObject({ valid: false });
    expect(validateWebhookUrl(VALID_URL.replace("://", "://test-user@"))).toMatchObject({ valid: false });
    expect(validateWebhookUrl(VALID_URL.replace("://", "://:test-password@"))).toMatchObject({ valid: false });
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

  const room = { roomName: "A&B\r\n<Lab>", roomUrl: "https://typing.example.org/r/lab" };
  const rankingUrl = room.roomUrl + "/ranking";
  const play = {
    ...room, packTitle: "<b>論文</b>用語", nickname: "<script>太郎</script>",
    score: 1850, rankGrade: "B" as const, keysPerSec: 6.2, accuracy: 98.5,
  };
  const escapedName = "&lt;script&gt;太郎&lt;/script&gt;";
  const escapedPack = "&lt;b&gt;論文&lt;/b&gt;用語";
  const result = `<b>${escapedName}</b>　1850 pt（B）`;
  const stats = "6.2 打/秒・正確率 98.5%";
  const playButton = [["プレイする", room.roomUrl]];

  it.each([
    {
      event: { ...room, type: "test" },
      title: "打鍵部｜接続テスト",
      text: "「A&amp;B &lt;Lab&gt;」の通知がこのスペースに届きました。",
      buttons: playButton,
    },
    {
      event: { ...room, type: "training_pass", nickname: play.nickname, dan: 1 },
      title: "基礎練習",
      text: `<b>${escapedName}</b> さんが初段に合格しました！`,
      buttons: [["基礎練習を開く", room.roomUrl]],
    },
    {
      event: { ...room, type: "new_pack", packTitle: play.packTitle, wordCount: 30 },
      title: "新しい問題集が追加されました",
      text: `<b>${escapedPack}</b>（全 30 問）`,
      buttons: playButton,
    },
    {
      event: { ...play, type: "every_play" },
      title: `プレイ結果｜${escapedPack}`,
      text: `${result}<br>${stats}`,
      buttons: playButton,
    },
    {
      event: { ...play, type: "personal_best", diff: 50 },
      title: `自己ベスト更新｜${escapedPack}`,
      text: `${result}（+50 pt）<br>${stats}`,
      buttons: playButton,
    },
    {
      event: {
        ...play, type: "new_leader", rankingUrl, previousLeader: "花子 & 次郎",
        top3: [{ nickname: play.nickname, score: play.score }, { nickname: "花子 & 次郎", score: 1800 }],
      },
      title: `王座交代（今週の1位）｜${escapedPack}`,
      text: `${result}（前回の1位：花子 &amp; 次郎）<br>${stats}` +
        `<br>🥇 ${escapedName}　1,850 pt<br>🥈 花子 &amp; 次郎　1,800 pt`,
      buttons: [["60秒で挑戦する", room.roomUrl], ["番付を見る", rankingUrl]],
    },
    {
      event: {
        ...room, type: "weekly_digest", roomUrl: rankingUrl, weekKey: "2026-W50",
        top3: [{ rank: 1, nickname: play.nickname, score: 2100, packTitle: play.packTitle }],
        growthMvp: { nickname: "花子 & 次郎", improvement: 320, improvementPct: 24 },
        mostActive: { nickname: "<太郎>", playCount: 15 },
        weeklyTotalKeys: 12000, weeklyTotalPlays: 34,
      },
      title: "週間番付まとめ（2026-W50）",
      text: `<b>1位</b>　${escapedName}　2100 pt（${escapedPack}）` +
        "<br>伸び幅賞：花子 &amp; 次郎（+320 pt / +24%）<br>最多プレイ：&lt;太郎&gt;（15回）" +
        "<br>今週の合計：12000 打鍵・34 プレイ",
      buttons: [["番付を見る", rankingUrl]],
    },
  ] satisfies { event: WebhookEventPayload; title: string; text: string; buttons: string[][] }[])(
    "builds an HTML-escaped cardsV2 payload for $event.type", ({ event, title, text, buttons }) => {
      const links = buttons.map(([label, url]) => ({
        text: label, onClick: { openLink: { url } },
      }));
      const expected = {
        cardsV2: [{
          cardId: `dakenbu-${event.type}`,
          card: {
            header: { title, subtitle: "A&amp;B &lt;Lab&gt;" },
            sections: [{ widgets: [{ textParagraph: { text } }, { buttonList: { buttons: links } }] }],
          },
        }],
      };
      expect(buildGoogleChatPayload(event)).toStrictEqual(expected);
      expect(buildWebhookPayload("google_chat", event)).toStrictEqual(expected);
    },
  );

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
