declare module "virtual:challenge-words" {
  const words: Record<import("./challenges").ChallengeId, import("./types").WordItem[]>;
  export default words;
}
