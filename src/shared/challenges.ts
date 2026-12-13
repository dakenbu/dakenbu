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
