import { challengeActions, podiumLines } from "./leaderboard";
import { rankName } from "../../shared/training-rank";
import type { WebhookEventPayload } from "./webhook";

// Only signed Power Automate workflow triggers in Microsoft's public cloud.
export function isTeamsWorkflow(url: URL): boolean {
  const query = url.searchParams;
  return (
    url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash &&
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.environment\.api\.powerplatform\.com$/.test(url.hostname) &&
    /^\/powerautomate\/automations\/direct\/(?:cu\/\d+\/)?workflows\/[a-f0-9]{32}\/triggers\/manual\/paths\/invoke$/i.test(url.pathname) &&
    ["api-version", "sp", "sv", "sig"].every((key) =>
      query.getAll(key).length === 1 && Boolean(query.get(key)?.trim())
    )
  );
}

// Keep user-supplied names literal inside Adaptive Card Markdown.
function literal(value: string) {
  return value.replace(/[\r\n]+/g, " ").replace(/[\\*_\[\]`<>]/g, "\\$&");
}

function lines(event: WebhookEventPayload): string[] {
  const room = literal(event.roomName);
  switch (event.type) {
    case "training_pass":
      return [`基礎練習｜${room}`, `${literal(event.nickname)} さんが${rankName(event)}に合格しました！`];
    case "test":
      return ["打鍵部｜接続テスト", `「${room}」の通知がこのチャネルに届きました。`];
    case "new_pack":
      return [`新しいお題｜${room}`, `${literal(event.packTitle)}（全${event.wordCount}問）`];
    case "weekly_digest": {
      const { growthMvp, mostActive } = event;
      const results = event.top3.map((row) =>
        `${row.rank}位　${literal(row.nickname)}　${row.score} pt（${literal(row.packTitle)}）`
      );
      if (!results.length) results.push("今週はまだ記録がありません。");
      if (growthMvp) results.push(`成長賞　${literal(growthMvp.nickname)}（+${growthMvp.improvement} pt / +${growthMvp.improvementPct}%）`);
      if (mostActive) results.push(`最多チャレンジ賞　${literal(mostActive.nickname)}（${mostActive.playCount}回）`);
      return [`週間番付｜${room}（${event.weekKey}）`, ...results,
        `合計 ${event.weeklyTotalKeys} 打鍵・${event.weeklyTotalPlays} プレイ`];
    }
    case "new_leader":
    case "personal_best":
    case "every_play": {
      let title = "プレイ結果";
      let detail = "";
      if (event.type === "new_leader") {
        title = event.previousLeader ? "王座交代！" : "今週の初代1位！";
        if (event.previousLeader) detail = `（前回の1位　${literal(event.previousLeader)}）`;
      } else if (event.type === "personal_best") {
        title = event.diff ? "自己ベスト更新" : "初記録";
        if (event.diff) detail = `（+${event.diff} pt）`;
      }
      return [`${title}｜${literal(event.packTitle)}`,
        `${literal(event.nickname)}　${event.score} pt（${event.rankGrade}）${detail}`,
        `${event.keysPerSec} 打/秒　正確率 ${event.accuracy}%`,
        ...(event.type === "new_leader" ? podiumLines(event.top3, literal) : [])];
    }
  }
}

export function buildTeamsPayload(event: WebhookEventPayload) {
  return {
    type: "message",
    attachments: [{
      contentType: "application/vnd.microsoft.card.adaptive",
      contentUrl: null,
      content: {
        type: "AdaptiveCard",
        version: "1.2",
        body: lines(event).map((text, index) => ({
          type: "TextBlock", text, wrap: true, spacing: "Small",
          weight: index === 0 ? "Bolder" : "Default",
        })),
        actions: event.type === "new_leader"
          ? challengeActions(event).map(action => ({ type: "Action.OpenUrl", ...action }))
          : [{
              type: "Action.OpenUrl",
              title: event.type === "weekly_digest" ? "番付を見る"
                : event.type === "training_pass" ? "基礎練習を開く" : "プレイする",
              url: event.roomUrl,
            }],
      },
    }],
  };
}
