import { challengeActions, podiumLines } from "./leaderboard";
import { rankName } from "../../shared/training-rank";
import type { WebhookEventPayload } from "./webhook";

// Strict allowlist for Google Chat Incoming Webhooks.
export function isGoogleChatWebhook(url: URL): boolean {
  const query = url.searchParams;
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.hash &&
    url.hostname.toLowerCase() === "chat.googleapis.com" &&
    /^\/v1\/spaces\/[A-Za-z0-9_-]+\/messages$/.test(url.pathname) &&
    ["key", "token"].every(
      (k) => query.getAll(k).length === 1 && Boolean(query.get(k)?.trim()),
    )
  );
}

// Escape HTML entities inside Google Chat textParagraph widgets.
function escapeHtml(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildContent(event: WebhookEventPayload): {
  title: string;
  subtitle: string;
  lines: string[];
  buttonLabel: string;
} {
  const room = escapeHtml(event.roomName);

  switch (event.type) {
    case "training_pass":
      return {
        title: "基礎練習",
        subtitle: room,
        lines: [`<b>${escapeHtml(event.nickname)}</b> さんが${rankName(event)}に合格しました！`],
        buttonLabel: "基礎練習を開く",
      };
    case "test":
      return {
        title: "打鍵部｜接続テスト",
        subtitle: room,
        lines: [`「${room}」の通知がこのスペースに届きました。`],
        buttonLabel: "プレイする",
      };

    case "new_pack":
      return {
        title: "新しい問題集が追加されました",
        subtitle: room,
        lines: [`<b>${escapeHtml(event.packTitle)}</b>（全 ${event.wordCount} 問）`],
        buttonLabel: "プレイする",
      };

    case "weekly_digest": {
      const lines: string[] = [];
      if (event.top3.length === 0) {
        lines.push("今週はまだ記録がありません。");
      } else {
        for (const row of event.top3) {
          lines.push(
            `<b>${row.rank}位</b>　${escapeHtml(row.nickname)}　${row.score} pt（${escapeHtml(row.packTitle)}）`,
          );
        }
      }
      if (event.growthMvp) {
        lines.push(
          `伸び幅賞：${escapeHtml(event.growthMvp.nickname)}（+${event.growthMvp.improvement} pt / +${event.growthMvp.improvementPct}%）`,
        );
      }
      if (event.mostActive) {
        lines.push(
          `最多プレイ：${escapeHtml(event.mostActive.nickname)}（${event.mostActive.playCount}回）`,
        );
      }
      lines.push(`今週の合計：${event.weeklyTotalKeys} 打鍵・${event.weeklyTotalPlays} プレイ`);
      return {
        title: `週間番付まとめ（${escapeHtml(event.weekKey)}）`,
        subtitle: room,
        lines,
        buttonLabel: "番付を見る",
      };
    }

    case "new_leader":
    case "personal_best":
    case "every_play": {
      let title = "プレイ結果";
      let detail = "";
      if (event.type === "new_leader") {
        title = event.previousLeader ? "王座交代（今週の1位）" : "今週の1位";
        if (event.previousLeader) {
          detail = `（前回の1位：${escapeHtml(event.previousLeader)}）`;
        }
      } else if (event.type === "personal_best") {
        title = event.diff ? "自己ベスト更新" : "初記録";
        if (event.diff) detail = `（+${event.diff} pt）`;
      }

      return {
        title: `${title}｜${escapeHtml(event.packTitle)}`,
        subtitle: room,
        lines: [
          `<b>${escapeHtml(event.nickname)}</b>　${event.score} pt（${escapeHtml(event.rankGrade)}）${detail}`,
          `${event.keysPerSec} 打/秒・正確率 ${event.accuracy}%`,
          ...(event.type === "new_leader" ? podiumLines(event.top3, escapeHtml) : []),
        ],
        buttonLabel: "プレイする",
      };
    }
  }
}

export function buildGoogleChatPayload(event: WebhookEventPayload) {
  const { title, subtitle, lines, buttonLabel } = buildContent(event);
  return {
    cardsV2: [
      {
        cardId: `dakenbu-${event.type}`,
        card: {
          header: {
            title,
            subtitle,
          },
          sections: [
            {
              widgets: [
                {
                  textParagraph: {
                    text: lines.join("<br>"),
                  },
                },
                {
                  buttonList: {
                    buttons: (event.type === "new_leader"
                      ? challengeActions(event)
                      : [{ title: buttonLabel, url: event.roomUrl }]
                    ).map(action => ({
                      text: action.title,
                      onClick: { openLink: { url: action.url } },
                    })),
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  };
}
