declare module "virtual:challenge-words" {
  const words: Record<import("./challenges").ChallengeId, import("./types").WordItem[]>;
  export const revisions: Record<import("./challenges").ChallengeId, Record<import("./types").InputMethod, string>>;
  export default words;
}
