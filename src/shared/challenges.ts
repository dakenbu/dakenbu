export const CHALLENGES = {
  quantum: {
    title: "量子力学タイピング",
    label: "量子力学",
    intro: "波動関数から量子もつれまで。60秒で何語打てる？",
    path: "/open/quantum",
  },
  physics: {
    title: "物理学者なら打てるタイピング",
    label: "物理あるある",
    intro: "「あとは自明である」など、講義やゼミで耳にするひと言を60秒で。",
    path: "/open/often",
  },
} as const;

export type ChallengeId = keyof typeof CHALLENGES;

export const CHALLENGE_IDS = Object.keys(CHALLENGES) as ChallengeId[];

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
  return value === "quantum" || value === "physics";
}

export function challengeForPath(path: string): ChallengeId | null {
  const normalized = path.replace(/\/$/, "");
  if (normalized === CHALLENGES.quantum.path) return "quantum";
  if (normalized === CHALLENGES.physics.path) return "physics";
  return null;
}

export function legacyChallengeRedirect(path: string): string | null {
  const normalized = path.replace(/\/$/, "");
  if (normalized === "/quantum") return CHALLENGES.quantum.path;
  if (normalized === "/physics" || normalized === "/open/physics" || normalized === "/often") {
    return CHALLENGES.physics.path;
  }
  if (normalized === "/open") return CHALLENGES.quantum.path;
  return null;
}
