import { challengeActions, podiumLines, type PodiumEntry } from "./leaderboard";
import { and, eq, gte, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { getJstDayKey } from "../../shared/scoring";
import { rankName } from "../../shared/training-rank";
import { webhookProvider, type RankGrade, type WebhookProvider } from "../../shared/types";
import * as schema from "../db/schema";
import { decryptSecret, sha256Base64Url } from "./crypto";
import type { TeamsBotCredentials } from "./env";
import { buildGoogleChatPayload, isGoogleChatWebhook } from "./google-chat";
import { buildTeamsPayload, isTeamsWorkflow } from "./teams";
import {
  isAllowedTeamsServiceUrl,
  sendTeamsBotProactive,
  TeamsBotAuthError,
  type TeamsBotTarget,
} from "./teams-bot";

const MAX_NOTIFICATIONS_PER_MINUTE = 5;

function isSlackWebhook(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.hostname.toLowerCase() === "hooks.slack.com" &&
    /^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9_-]{8,}$/.test(url.pathname)
  );
}

function isDiscordWebhook(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    (host !== "discord.com" && host !== "discordapp.com") ||
    !/^\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{10,}$/.test(url.pathname)
  ) {
    return false;
  }
  // Allow only an optional numeric thread_id query parameter.
  for (const [key, val] of url.searchParams.entries()) {
    if (key !== "thread_id" || !/^\d+$/.test(val)) return false;
  }
  return url.searchParams.getAll("thread_id").length <= 1;
}

export interface WebhookValidationResult {
  valid: boolean;
  provider?: WebhookProvider;
  urlHint?: string;
  error?: string;
}

/**
 * Strict SSRF-safe webhook URL whitelist validation & provider auto-detection.
 */
export function validateWebhookUrl(rawUrl: string): WebhookValidationResult {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "有効なURL形式で入力してください" };
  }

  if (parsed.protocol !== "https:") {
    return { valid: false, error: "HTTPSのWebhook URLのみ登録できます" };
  }

  let provider: WebhookProvider | null = null;
  if (isSlackWebhook(parsed)) {
    provider = "slack";
  } else if (isDiscordWebhook(parsed)) {
    provider = "discord";
  }

  if (isTeamsWorkflow(parsed)) {
    return { valid: true, provider: "teams", urlHint: "Microsoft Teams（Workflows）" };
  }

  if (isGoogleChatWebhook(parsed)) {
    return { valid: true, provider: "google_chat", urlHint: "Google Chat（Webhook）" };
  }

  if (!provider) {
    return {
      valid: false,
      error:
        "Slack・Discord・Google Chat の Webhook URL か、Teams のワークフローで発行した URL を末尾まで貼り付けてください。",
    };
  }

  const tail = parsed.pathname.slice(-4);
  const urlHint = `${parsed.origin}/...${tail}`;
  return { valid: true, provider, urlHint };
}

export type WebhookEventPayload =
  | {
      type: "training_pass";
      roomName: string;
      roomUrl: string;
      nickname: string;
      grade?: number;
      dan?: number;
    }
  | {
      type: "test";
      roomName: string;
      roomUrl: string;
    }
  | {
      type: "new_leader";
      rankingUrl: string;
      top3: PodiumEntry[];
      roomName: string;
      roomUrl: string;
      packTitle: string;
      nickname: string;
      previousLeader: string | null;
      score: number;
      rankGrade: RankGrade;
      keysPerSec: number;
      accuracy: number;
    }
  | {
      type: "personal_best";
      roomName: string;
      roomUrl: string;
      packTitle: string;
      nickname: string;
      score: number;
      diff: number | null;
      rankGrade: RankGrade;
      keysPerSec: number;
      accuracy: number;
    }
  | {
      type: "new_pack";
      roomName: string;
      roomUrl: string;
      packTitle: string;
      wordCount: number;
    }
  | {
      type: "every_play";
      roomName: string;
      roomUrl: string;
      packTitle: string;
      nickname: string;
      score: number;
      rankGrade: RankGrade;
      keysPerSec: number;
      accuracy: number;
    }
  | {
      type: "weekly_digest";
      roomName: string;
      roomUrl: string;
      weekKey: string;
      top3: Array<{ rank: number; nickname: string; score: number; packTitle: string }>;
      growthMvp: { nickname: string; improvement: number; improvementPct: number } | null;
      mostActive: { nickname: string; playCount: number } | null;
      weeklyTotalKeys: number;
      weeklyTotalPlays: number;
    };

/**
 * Escape user-controlled strings in Slack mrkdwn / fallback text so mentions
 * (`<!channel>`, `<!here>`, `<@U...>`) and spoofed `<url|label>` links cannot fire.
 */
function escapeSlack(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Escape user-controlled strings in Discord embed Markdown.
 */
function escapeDiscord(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\*_`~\[\]<>|]/g, "\\$&");
}

function buildSlackPayload(event: WebhookEventPayload): Record<string, unknown> {
  switch (event.type) {
    case "training_pass": {
      const line = `${escapeSlack(event.nickname)} さんが基礎練習の${rankName(event)}に合格しました！`;
      return {
        text: line,
        blocks: [{
          type: "section",
          text: { type: "mrkdwn", text: `*${escapeSlack(event.roomName)}*　${line}\n<${event.roomUrl}|基礎練習を開く>` },
        }],
      };
    }
    case "test": {
      const roomName = escapeSlack(event.roomName);
      return {
        text: `✅ 打鍵部 通知テスト成功（${roomName}）`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `*✅ 打鍵部 Webhook 接続テスト成功！*\nルーム *${roomName}* からの通知が正常に届いています。\n<${event.roomUrl}|▶ プレイ画面を開く>`,
            },
          },
        ],
      };
    }

    case "new_leader": {
      const title = event.previousLeader ? "王座交代！" : "今週の初代1位！";
      const headline = `👑 ${title}【${event.packTitle}】`;
      return {
        text: `👑 ${title}【${escapeSlack(event.packTitle)}】 ${escapeSlack(event.nickname)}さんが ${event.score} pt で今週の1位に！`,
        blocks: [
          {
            type: "section",
            text: {
              type: "plain_text",
              text: [headline, `${event.nickname}さんが今週の1位になりました！`,
                ...podiumLines(event.top3, name => name)].join("\n"),
            },
          },
          {
            type: "context",
            elements: [{
              type: "plain_text",
              text: `${event.rankGrade} ｜ ${event.keysPerSec} 打/秒 ｜ 正確率 ${event.accuracy}%`,
            }],
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: challengeActions(event).map(a => `<${a.url}|${a.title}>`).join("　｜　"),
            },
          },
        ],
      };
    }

    case "personal_best": {
      const packTitle = escapeSlack(event.packTitle);
      const nickname = escapeSlack(event.nickname);
      const diffLabel =
        event.diff !== null && event.diff > 0
          ? `自己ベストを *+${event.diff} pt* 更新しました！`
          : `初記録を樹立しました！`;
      return {
        text: `🔥 ${nickname}さんが「${packTitle}」で ${event.score}pt！`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `🔥 *自己ベスト更新！* 【${packTitle}】\n*${nickname}* さんが${diffLabel}`,
            },
          },
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: `スコア: *${event.score} pt* (${event.rankGrade}) ｜ 速度: *${event.keysPerSec} 打/秒* ｜ 正確率: *${event.accuracy}%* ｜ <${event.roomUrl}|プレイする>`,
              },
            ],
          },
        ],
      };
    }

    case "new_pack": {
      const packTitle = escapeSlack(event.packTitle);
      return {
        text: `🆕 新しいお題パック「${packTitle}」が追加されました！`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `🆕 *新しいお題パックが追加されました！*\n*『${packTitle}』*（全 ${event.wordCount} 問）\n初代1位を狙ってみましょう → <${event.roomUrl}|今すぐプレイ>`,
            },
          },
        ],
      };
    }

    case "every_play": {
      const packTitle = escapeSlack(event.packTitle);
      const nickname = escapeSlack(event.nickname);
      return {
        text: `⌨️ ${nickname}さんが「${packTitle}」をプレイ：${event.score}pt`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `⌨️ *${nickname}* さんが【${packTitle}】をプレイしました\nスコア: *${event.score} pt* (${event.rankGrade}) ｜ ${event.keysPerSec} 打/秒 ｜ 正確率 ${event.accuracy}%`,
            },
          },
        ],
      };
    }

    case "weekly_digest": {
      const roomName = escapeSlack(event.roomName);
      const medals = ["🥇", "🥈", "🥉"];
      const topLines =
        event.top3.length > 0
          ? event.top3
              .map(
                (t, idx) =>
                  `${medals[idx] ?? "•"} *${escapeSlack(t.nickname)}* — *${t.score} pt* （${escapeSlack(t.packTitle)}）`,
              )
              .join("\n")
          : "今週はまだプレイ記録がありません。来週こそ挑戦しましょう！";

      const highlights: string[] = [];
      if (event.growthMvp) {
        highlights.push(
          `📈 *今週の成長賞*: *${escapeSlack(event.growthMvp.nickname)}* さん (+${event.growthMvp.improvement} pt / +${event.growthMvp.improvementPct}%)`,
        );
      }
      if (event.mostActive) {
        highlights.push(
          `🔥 *最多チャレンジ賞*: *${escapeSlack(event.mostActive.nickname)}* さん (${event.mostActive.playCount} 回プレイ)`,
        );
      }
      highlights.push(
        `⌨️ *ルーム合計*: *${event.weeklyTotalKeys.toLocaleString()} 打鍵*（計 ${event.weeklyTotalPlays} プレイ）`,
      );

      return {
        text: `📊 ${roomName} 今週のタイピングダイジェスト (${event.weekKey})`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `📊 *${roomName} — 今週のタイピングダイジェスト (${event.weekKey})*\n\n*🏆 今週のTOPスコア*\n${topLines}\n\n${highlights.join("\n")}\n\n<${event.roomUrl}|▶ ランキングを見る・プレイする>`,
            },
          },
        ],
      };
    }
  }
}

function buildDiscordPayload(event: WebhookEventPayload): Record<string, unknown> {
  const colorMap: Record<WebhookEventPayload["type"], number> = {
    training_pass: 0x176448,
    test: 0x22c55e,
    new_leader: 0xf59e0b,
    personal_best: 0x6366f1,
    new_pack: 0x06b6d4,
    every_play: 0x64748b,
    weekly_digest: 0x8b5cf6,
  };
  const noMentions = { allowed_mentions: { parse: [] as string[] } };

  switch (event.type) {
    case "training_pass":
      return {
        ...noMentions,
        embeds: [{
          title: `基礎練習｜${escapeDiscord(event.roomName)}`,
          description: `**${escapeDiscord(event.nickname)}** さんが${rankName(event)}に合格しました！\n[基礎練習を開く](${event.roomUrl})`,
          color: colorMap.training_pass,
        }],
      };
    case "test":
      return {
        ...noMentions,
        embeds: [
          {
            title: "✅ 打鍵部 Webhook 接続テスト成功！",
            description: `ルーム **${escapeDiscord(event.roomName)}** からの通知が正常に届いています。\n[▶ プレイ画面を開く](${event.roomUrl})`,
            color: colorMap.test,
          },
        ],
      };

    case "new_leader":
      return {
        ...noMentions,
        embeds: [
          {
            title: `👑 ${event.previousLeader ? "王座交代！" : "今週の初代1位！"}【${event.packTitle}】`,
            description: [
              "今週の番付",
              ...podiumLines(event.top3, escapeDiscord),
              "",
              challengeActions(event).map(a => `[▶ ${a.title}](${a.url})`).join("　｜　"),
            ].join("\n"),
            color: colorMap.new_leader,
            fields: [
              { name: "スコア", value: `${event.score} pt (${event.rankGrade})`, inline: true },
              { name: "打鍵速度", value: `${event.keysPerSec} 打/秒`, inline: true },
              { name: "正確率", value: `${event.accuracy}%`, inline: true },
            ],
          },
        ],
      };

    case "personal_best":
      return {
        ...noMentions,
        embeds: [
          {
            title: `🔥 自己ベスト更新！【${event.packTitle}】`,
            description:
              event.diff !== null && event.diff > 0
                ? `**${escapeDiscord(event.nickname)}** さんが自己ベストを **+${event.diff} pt** 更新！\n[▶ プレイする](${event.roomUrl})`
                : `**${escapeDiscord(event.nickname)}** さんが初記録を樹立しました！\n[▶ プレイする](${event.roomUrl})`,
            color: colorMap.personal_best,
            fields: [
              { name: "スコア", value: `${event.score} pt (${event.rankGrade})`, inline: true },
              { name: "打鍵速度", value: `${event.keysPerSec} 打/秒`, inline: true },
              { name: "正確率", value: `${event.accuracy}%`, inline: true },
            ],
          },
        ],
      };

    case "new_pack":
      return {
        ...noMentions,
        embeds: [
          {
            title: `🆕 新しいお題パックが追加されました！`,
            description: `**『${escapeDiscord(event.packTitle)}』**（全 ${event.wordCount} 問）\n初代1位を狙おう → [今すぐプレイ](${event.roomUrl})`,
            color: colorMap.new_pack,
          },
        ],
      };

    case "every_play":
      return {
        ...noMentions,
        embeds: [
          {
            title: `⌨️ プレイ記録【${event.packTitle}】`,
            description: `**${escapeDiscord(event.nickname)}** — **${event.score} pt** (${event.rankGrade}) / ${event.keysPerSec} 打/秒 / 正確率 ${event.accuracy}%`,
            color: colorMap.every_play,
          },
        ],
      };

    case "weekly_digest": {
      const medals = ["🥇", "🥈", "🥉"];
      const topLines =
        event.top3.length > 0
          ? event.top3
              .map(
                (t, idx) =>
                  `${medals[idx] ?? "•"} **${escapeDiscord(t.nickname)}** — **${t.score} pt** （${escapeDiscord(t.packTitle)}）`,
              )
              .join("\n")
          : "今週はまだプレイ記録がありません。";

      const fields = [
        {
          name: "⌨️ ルーム合計",
          value: `${event.weeklyTotalKeys.toLocaleString()} 打鍵（${event.weeklyTotalPlays} プレイ）`,
          inline: false,
        },
      ];
      if (event.growthMvp) {
        fields.push({
          name: "📈 今週の成長賞",
          value: `**${escapeDiscord(event.growthMvp.nickname)}** (+${event.growthMvp.improvement} pt / +${event.growthMvp.improvementPct}%)`,
          inline: true,
        });
      }
      if (event.mostActive) {
        fields.push({
          name: "🔥 最多チャレンジ賞",
          value: `**${escapeDiscord(event.mostActive.nickname)}** (${event.mostActive.playCount} 回)`,
          inline: true,
        });
      }

      return {
        ...noMentions,
        embeds: [
          {
            title: `📊 ${event.roomName} 今週のタイピングダイジェスト (${event.weekKey})`,
            description: `**🏆 今週のTOPスコア**\n${topLines}\n\n[▶ ランキングを見る](${event.roomUrl})`,
            color: colorMap.weekly_digest,
            fields,
          },
        ],
      };
    }
  }
}

export async function canSendPersonalBestToday(
  db: DrizzleD1Database<typeof schema>,
  roomId: string,
  memberId: string,
  packId: string,
): Promise<boolean> {
  const dayKey = getJstDayKey();
  const existing = await db.query.notificationLogs.findFirst({
    where: and(
      eq(schema.notificationLogs.roomId, roomId),
      eq(schema.notificationLogs.memberId, memberId),
      eq(schema.notificationLogs.packId, packId),
      eq(schema.notificationLogs.eventType, "personal_best"),
      eq(schema.notificationLogs.dayKey, dayKey),
    ),
  });
  return !existing;
}

export function buildWebhookPayload(provider: string, event: WebhookEventPayload) {
  if (provider === "teams") return buildTeamsPayload(event);
  if (provider === "google_chat") return buildGoogleChatPayload(event);
  if (provider === "discord") return buildDiscordPayload(event);
  return {
    ...buildSlackPayload(event),
    unfurl_links: false,
    unfurl_media: false,
  };
}

// Bind a member's opt-in to this nickname and this specific installation.
// Replacing a webhook (even with one of the same type) requires a fresh choice.
export async function trainingNotification(
  hook: Pick<typeof schema.roomWebhooks.$inferSelect, "enabled" | "provider" | "encryptedUrl"> | undefined,
  memberId: string, nickname: string,
) {
  const provider = webhookProvider(hook?.provider);
  if (!hook?.enabled || !provider) return null;
  const target = await sha256Base64Url(JSON.stringify([memberId, nickname, provider, hook.encryptedUrl]));
  return { provider, target };
}

export type DeliveryResult =
  | { ok: true }
  | { ok: false; error: string; code?: "delivery_unconfirmed" | "destination_changed" | "signed-out" };

// A redacted URL can be identical for different destinations. Use the
// stored installation, without putting its URL or ciphertext on the wire.
export function webhookVersion(encryptedUrl: string) {
  return sha256Base64Url("webhook-version:" + encryptedUrl);
}

// The service may already have accepted a message when its reply or our
// receipt log is lost. Do not invite a second delivery in that case.
function deliveryError(error: string, status?: number): DeliveryResult {
  return status === undefined || status >= 500 || status === 408
    ? { ok: false, error, code: "delivery_unconfirmed" }
    : { ok: false, error };
}

export async function dispatchRoomWebhook(params: {
  db: DrizzleD1Database<typeof schema>;
  encryptionKey: string;
  teamsBot?: TeamsBotCredentials | null;
  roomId: string;
  event: WebhookEventPayload;
  manualTarget?: string;
  authorize?: () => Promise<boolean>;
  notificationVersion?: string;
  memberId?: string;
  trainingTarget?: string;
  packId?: string;
  bypassRateLimit?: boolean;
}): Promise<DeliveryResult> {
  const { db, encryptionKey, teamsBot, roomId, event, memberId, packId, bypassRateLimit } = params;
  const denied = { ok: false, code: "signed-out", error: "ログインが終了しました。" } as const;

  // An automatic event was selected under one set of preferences. Never
  // combine those preferences with a destination from a later save.
  const webhook = await db.query.roomWebhooks.findFirst({
    where: and(eq(schema.roomWebhooks.roomId, roomId), params.notificationVersion === undefined ? undefined
      : sql`EXISTS (SELECT 1 FROM rooms WHERE id = ${roomId} AND notification_version = ${params.notificationVersion})`),
  });

  if (params.manualTarget !== undefined && (!webhook || await webhookVersion(webhook.encryptedUrl) !== params.manualTarget)) {
    return { ok: false, code: "destination_changed", error: "通知先が変更されました。画面を再読み込みして通知先を確認してください。" };
  }

  if (!webhook || (!webhook.enabled && event.type !== "test")) {
    return { ok: false, error: "Webhookが設定されていないか無効です" };
  }
  if (event.type === "training_pass") {
    const current = memberId && await trainingNotification(webhook, memberId, event.nickname);
    if (!current || current.target !== params.trainingTarget) {
      return { ok: false, error: "基礎練習の通知先かニックネームが変わりました" };
    }
  }

  // Per-room rate limit (max 5 notifications / minute)
  if (!bypassRateLimit) {
    const oneMinuteAgo = Date.now() - 60_000;
    const recent = await db
      .select({ id: schema.notificationLogs.id })
      .from(schema.notificationLogs)
      .where(
        and(
          eq(schema.notificationLogs.roomId, roomId),
          gte(schema.notificationLogs.createdAt, oneMinuteAgo),
        ),
      );
    if (recent.length >= MAX_NOTIFICATIONS_PER_MINUTE) {
      console.log(JSON.stringify({ level: "warn", msg: "webhook_rate_limited", roomId }));
      return { ok: false, error: "レート制限により通知をスキップしました" };
    }
  }

  let decryptedPayload: string;
  try {
    decryptedPayload = await decryptSecret(webhook.encryptedUrl, encryptionKey);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "webhook_decrypt_failed", roomId, err: String(err) }));
    return { ok: false, error: "Webhook URLの復号に失敗しました" };
  }

  if (webhook.provider === "teams_bot") {
    if (!teamsBot) {
      return { ok: false, error: "Teams アプリの認証情報がサーバーに設定されていません" };
    }

    let target: TeamsBotTarget;
    try {
      target = JSON.parse(decryptedPayload) as TeamsBotTarget;
    } catch {
      return { ok: false, error: "Teams アプリの連携情報が破損しています。再連携してください。" };
    }

    if (
      !target.serviceUrl ||
      !target.conversationId ||
      !isAllowedTeamsServiceUrl(target.serviceUrl)
    ) {
      return { ok: false, error: "Teams アプリの連携先情報が不正です。再連携してください。" };
    }

    // Teams may need a separate token request before posting the activity.
    let revoked = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (params.authorize && !await params.authorize()) {
        revoked = true;
        throw new Error("signed-out");
      }
      return fetch(input, init);
    };
    try {
      const res = await sendTeamsBotProactive({ creds: teamsBot, target, event, fetchImpl });
      if (!res.ok) {
        console.error(
          JSON.stringify({
            level: "error",
            msg: "teams_bot_delivery_failed",
            roomId,
            status: res.status,
          }),
        );
        if (res.status === 403 || res.status === 404) {
          return {
            ok: false,
            error: "Teams チャネルへの投稿権限がありません。アプリが削除された場合は再連携してください。",
          };
        }
        return deliveryError(`Teams アプリ送信エラー (HTTP ${res.status})`, res.status);
      }

      await db.insert(schema.notificationLogs).values({
        id: crypto.randomUUID(),
        roomId,
        memberId: memberId ?? null,
        packId: packId ?? null,
        eventType: event.type,
        dayKey: getJstDayKey(),
        createdAt: Date.now(),
      });

      return { ok: true };
    } catch (err) {
      if (revoked) return denied;
      if (err instanceof TeamsBotAuthError) return { ok: false, error: err.message };
      console.error(JSON.stringify({ level: "error", msg: "teams_bot_fetch_exception", roomId }));
      return deliveryError("Teams アプリの送信結果を確認できませんでした");
    }
  }

  const webhookUrl = decryptedPayload;
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid || check.provider !== webhook.provider) {
    return { ok: false, error: check.error ?? "通知先の種類を確認してください" };
  }

  const body = buildWebhookPayload(webhook.provider, event);

  // Discord can acknowledge unsaved messages unless we request confirmation.
  const manual = event.type === "test" || params.manualTarget !== undefined;
  const confirmDiscord = manual && webhook.provider === "discord";
  const confirmChat = manual && webhook.provider === "google_chat";
  let destination = webhookUrl;
  if (confirmDiscord) {
    const url = new URL(webhookUrl);
    url.searchParams.set("wait", "true");
    destination = url.href;
  }

  if (params.authorize && !await params.authorize()) return denied;
  try {
    const res = await fetch(destination, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "webhook_delivery_failed",
          roomId,
          provider: webhook.provider,
          status: res.status,
        }),
      );
      return deliveryError(`Webhook送信エラー (HTTP ${res.status})`, res.status);
    }

    if (confirmDiscord || confirmChat) {
      const receipt = await res.json<{ id?: unknown; name?: unknown }>().catch(() => null);
      const confirmed = confirmDiscord
        ? typeof receipt?.id === "string" && /^\d+$/.test(receipt.id)
        : typeof receipt?.name === "string" && /^spaces\/[^/]+\/messages\/[^/]+$/.test(receipt.name);
      if (!confirmed) {
        return deliveryError("投稿を確認できませんでした。再送する前に通知先をご確認ください。");
      }
    }

    await db.insert(schema.notificationLogs).values({
      id: crypto.randomUUID(),
      roomId,
      memberId: memberId ?? null,
      packId: packId ?? null,
      eventType: event.type,
      dayKey: getJstDayKey(),
      createdAt: Date.now(),
    });

    return { ok: true };
  } catch {
    console.error(
      JSON.stringify({ level: "error", msg: "webhook_fetch_exception", roomId }),
    );
    return deliveryError("Webhookの送信結果を確認できませんでした");
  }
}
