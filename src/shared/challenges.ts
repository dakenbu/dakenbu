interface Challenge {
  title: string;
  label: string;
  homeDescription: string;
  intro: string;
  path: `/open/${string}`;
  sample: string;
  wordCount: number;
  nickname?: string;
  notesTitle?: string;
  figure?: "packet" | "pendulum";
  resultImageLayout: "figure" | "score";
  titleBreakAfter?: string;
  og: { description: string; imagePath: string; imageAlt: string; countPrefix?: string };
}

export const RESULT_IMAGE = { width: 1280, height: 1024, type: "image/png" } as const;

// Keys are persistent API, score and analytics IDs. Insertion order sets course numbers and menu order.
// Keep the prompts in separate CSV files so the home page never loads the question banks.
const catalog = {
  quantum: {
    title: "量子力学タイピング",
    label: "量子力学",
    homeDescription: "打った用語を解説でおさらい",
    intro: "60秒で何語打てる？　結果画面で用語の解説も読めます。",
    path: "/open/quantum",
    sample: "量子もつれ",
    wordCount: 200,
    nickname: "量子猫",
    figure: "packet",
    resultImageLayout: "score",
    og: {
      description:
        "シュレーディンガー方程式から量子もつれまで60秒チャレンジ。ログイン不要・解説メモ付きで公開ランキングに参加できます。",
      imagePath: "/og-quantum.png?v=3",
      imageAlt: "量子力学タイピング — シュレーディンガー方程式などを60秒で打つ公開タイピング（打鍵部）",
    },
  },
  physics: {
    title: "物理学者なら打てるタイピング",
    label: "物理あるある",
    homeDescription: "講義やゼミで耳にするひと言",
    intro: "講義やゼミで耳にするひと言を、60秒でいくつ打てる？",
    path: "/open/often",
    sample: "あとは自明である",
    wordCount: 200,
    nickname: "摩擦ゼロ",
    notesTitle: "今回打った物理あるある",
    figure: "pendulum",
    resultImageLayout: "score",
    titleBreakAfter: "物理学者なら",
    og: {
      countPrefix: "あるある",
      description:
        "「あとは自明である」「摩擦は無視する」など講義・ゼミの物理あるあるを60秒で打鍵。ログイン不要で公開ランキングに参加できます。",
      imagePath: "/og-often.png?v=3",
      imageAlt: "物理学者なら打てるタイピング — 「あとは自明である」など物理あるあるを60秒で打つ公開タイピング（打鍵部）",
    },
  },
  world: {
    title: "世界の国と地域",
    label: "世界の国と地域",
    homeDescription: "地図を塗りながら世界一周",
    intro: "地図で示した地名を60秒間で何問打てる？　このブラウザで全218問を打ち切ると世界一周です。",
    path: "/open/world",
    sample: "ブラジル",
    wordCount: 218,
    nickname: "旅する猫",
    notesTitle: "今回打った国と地域",
    resultImageLayout: "figure",
    og: {
      description: "地図に示された国や地域の名前を60秒で打とう。全218問で世界一周。ログイン不要で公開番付にも参加できます。",
      imagePath: "/og-world.png",
      imageAlt: "世界の国と地域 — 地図を塗りながら全218問で世界一周を目指す公開タイピング（打鍵部）",
    },
  },
} satisfies Record<string, Challenge>;

export type ChallengeId = keyof typeof catalog;
export const CHALLENGES: Readonly<Record<ChallengeId, Challenge>> = catalog;
export const CHALLENGE_IDS = Object.keys(catalog) as ChallengeId[];
export const DEFAULT_CHALLENGE: ChallengeId = "quantum";

export function mapChallenges<T>(value: (id: ChallengeId, course: Challenge) => T) {
  return Object.fromEntries(CHALLENGE_IDS.map(id => [id, value(id, CHALLENGES[id])])) as Record<ChallengeId, T>;
}

export function challengeNumber(id: ChallengeId) {
  return String(CHALLENGE_IDS.indexOf(id) + 1).padStart(2, "0");
}

export const OPEN_WEEKLY_ENABLED = false;
export const OPEN_NOTICE_LIMIT = 20;

// X notices use a single, plain display name. Do not turn player input
// into a link, mention, additional hashtag or another line in the notice.
// The public leaderboard itself still accepts its usual range of names.
export function canAnnounceNickname(name: string): boolean {
  const normalized = name.normalize("NFKC");
  return name.length > 0 && name.length <= 24 && name === name.trim() &&
    /^[\p{L}\p{M}\p{N}\p{Extended_Pictographic} _・ー+!?'()~-]+$/u.test(normalized) &&
    /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(normalized) &&
    !/https?|www\b|(?:\d[ ()-]*){10}/i.test(normalized);
}

export function isChallengeId(value: string): value is ChallengeId {
  return Object.hasOwn(CHALLENGES, value);
}

export function challengeForPath(path: string): ChallengeId | null {
  const normalized = path.replace(/\/$/, "");
  return CHALLENGE_IDS.find(id => CHALLENGES[id].path === normalized) ?? null;
}

export function legacyChallengeRedirect(path: string): string | null {
  const normalized = path.replace(/\/$/, "");
  if (normalized === "/quantum") return CHALLENGES.quantum.path;
  if (normalized === "/physics" || normalized === "/open/physics" || normalized === "/often") {
    return CHALLENGES.physics.path;
  }
  if (normalized === "/open") return CHALLENGES[DEFAULT_CHALLENGE].path;
  return null;
}
