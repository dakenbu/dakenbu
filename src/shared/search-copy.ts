import { GAME_DURATION_SEC } from "./scoring";
import { CHALLENGES, challengeForPath } from "./challenges";
import { karutaPath, matchPage, oguraPath, oguraStoryPath, type FixedPage, type OguraTarget, type RoomSection } from "./page-routes";
import cards from "../worker/lib/page-cards.json";

export const homeTitle = "打鍵部 — ひとりでもチームでも楽しめるタイピング練習";
export const homeQuestion = [`${GAME_DURATION_SEC}秒タイピング、`, "何問打てる？"] as const;
export const homeDescription = `打鍵部は、ひとりでもチームでも楽しめるタイピング練習サイトです。登録なしで${GAME_DURATION_SEC}秒の腕試し。基礎練習や長文打ち、耐久練習に無料で取り組めます。研究室や職場での全体練習にも使えます。`;
export const trainingDescription = "F と J に人差し指を置くところから始める、初心者向けのタイピング練習です。ホームポジションを覚え、ローマ字入力やJISかな入力を自分のペースで練習できます。";
export const practiceDescription = "タイピングの正確さと持久力を鍛える自主練です。自分のペースでじっくり打つか、時間を決めて挑戦するか、今日の練習を選びましょう。";
export const guides = {
  "/guide/start": ["研究室・チームで打鍵部を始める", "研究室や職場のチームでタイピングを練習する方法を紹介します。同じ問題集で毎週の最高得点を競えます。登録が必要なのはルームを作る人だけです。"],
  "/guide/room": ["ルーム設定ガイド", "タイピングの全体練習やチーム対戦の開き方を紹介します。ルームの設定から、交流戦の打鍵リレー、個人戦の打鍵杯、大会の運営までを解説します。"],
} as const;

type Card = keyof typeof cards;

export const pageCards = {
  "/demo": "demo",
  "/training": "training",
  "/practice": "practice",
  "/practice/long-text": "long-text",
  [oguraPath]: "ogura",
  [oguraStoryPath]: "ogura-17",
  [karutaPath]: "karuta",
  "/practice/endurance": "endurance",
  "/practice/overtime": "overtime",
  "/guide/romaji": "romaji",
  "/guide/start": "room",
  "/guide/room": "settings",
  "/guide/teams": "teams",
  "/guide/google-chat": "google-chat",
  "/docs/api": "ranking-api",
  "/about": "about",
  "/terms": "terms",
  "/privacy": "privacy",
  "/login": "login",
  "/verify-email": "verify-email",
  "/dashboard": "dashboard",
  "/dashboard/tournaments": "tournaments",
  "/tournaments/join": "tournament-join",
  "/live": "temporary-live",
} satisfies Record<FixedPage, Card>;

export const roomCards = {
  "": "room",
  live: "live",
  ranking: "ranking",
  training: "training",
} satisfies Record<RoomSection, Card>;

// Use only the public number and mode, even after a reveal or a completed run.
export function oguraMeta(path: string, target?: OguraTarget) {
  const card = target ? ({
    full: "ogura-full", lower: "ogura-shimonoku", author: "ogura-author",
    kimari: "ogura-kimariji", hundred: "ogura-all",
  } as const)[target.mode] : path === oguraStoryPath ? "ogura-17" : "ogura";
  const [label, description] = cards[card];
  const number = target && target.mode !== "hundred" && target.mode !== "kimari" ? `第${target.number}番　` : "";
  const pageName = target ? `百人一首　${number}${label}` : label;
  const heading = target && target.mode !== "hundred" ? cards.ogura[0] : pageName;
  const title = pageName + "｜打鍵部";
  const image = target?.mode === "full" ? "ogura-" + String(target.number).padStart(3, "0") : card;
  return { path, heading, title, description, imagePath: `/og-${image}.png`, imageAlt: title };
}

// Only pass a title from the published catalog. Never use a URL segment as copy.
export function searchDescription(path: string, title?: string): string {
  const topic = challengeForPath(path);
  if (topic) return CHALLENGES[topic].og.description;
  const route = matchPage(path);
  if (!route) return "";
  switch (route.page) {
    case "/":
    case "/demo": return homeDescription;
    case "/training": return trainingDescription;
    case "/practice": return practiceDescription;
    case "/practice/long-text": return "教養編・学部編・専門編から文章を選び、時間制限なしで最後まで打つタイピング練習です。";
    case oguraPath: return "小倉百人一首の全100首をローマ字入力かJISかな入力で打つタイピング練習です。縦書きと横書きを切り替えて、下の句や作者を当てられます。";
    case "ogura-practice": return oguraMeta(route.path, route.target).description;
    case karutaPath: return "小倉百人一首の第1〜3番を使う2人対戦です。上の句を読んで、下の句をローマ字で先に正しく打つと札を取れます。";
    case "/practice/endurance": return "3分・5分・10分から練習時間を選び、タイピングのペースと正確率の変化を確かめられます。";
    case "/practice/overtime": return "30秒の持ち時間から始めるタイピング練習です。正確に打つほど持ち時間を延ばせます。";
    case "/guide/start":
    case "/guide/room": return guides[route.page][1];
    case "passage": return title ? `「${title}」を自分のペースで最後まで打つタイピング練習です。` : "";
    case "room": return cards[roomCards[route.section]][1];
    case "settings": return cards.settings[1];
    case "invite": return cards["temporary-live"][1];
    case "tournament": return cards.tournaments[1];
    case "invalid-tournament-invite": return cards["tournament-join"][1];
    default: return cards[pageCards[route.page]][1];
  }
}
