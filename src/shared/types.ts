export type UserPlan = "free" | "pro";
export type WebhookProvider = "slack" | "discord" | "teams" | "teams_bot" | "google_chat";

export function webhookProvider(value?: string): WebhookProvider | null {
  return value === "slack" ||
    value === "discord" ||
    value === "teams" ||
    value === "teams_bot" ||
    value === "google_chat"
    ? value
    : null;
}

export function isTeamsProvider(provider: WebhookProvider | null | undefined): boolean {
  return provider === "teams" || provider === "teams_bot";
}

export function providerDisplayName(provider: WebhookProvider | null | undefined): string {
  if (provider === "slack") return "SLACK";
  if (provider === "discord") return "DISCORD";
  if (provider === "teams" || provider === "teams_bot") return "Microsoft Teams";
  if (provider === "google_chat") return "Google Chat";
  return "";
}

export function providerShortName(provider: WebhookProvider | null | undefined): string {
  if (provider === "slack") return "SLACK";
  if (provider === "discord") return "DISCORD";
  if (provider === "teams" || provider === "teams_bot") return "Teams";
  if (provider === "google_chat") return "Google Chat";
  return "";
}
export type PackVisibility = "preset" | "private" | "public";
export type RankGrade = "S+" | "S" | "A" | "B" | "C" | "D";

export interface NotifyConfig {
  onNewLeader: boolean;
  onPersonalBest: boolean;
  onTrainingPass: boolean;
  onNewPack: boolean;
  onWeeklyDigest: boolean;
  onEveryPlay: boolean;
}

export const DEFAULT_NOTIFY_CONFIG: NotifyConfig = {
  onNewLeader: true,
  onPersonalBest: true,
  onTrainingPass: true,
  onNewPack: true,
  onWeeklyDigest: false,
  onEveryPlay: false,
};

export interface WordItem {
  id: string;
  /** Extra whole-prompt readings. Omit to use the shared dictionary, [] to opt out. */
  alternatives?: string[];
  display: string;
  reading: string;
  hint?: string | null;
}

export interface WordPackSummary {
  id: string;
  roomId: string | null;
  title: string;
  description: string;
  visibility: PackVisibility;
  isActive: boolean;
  wordCount: number;
  createdAt: number;
}

export interface WordPackDetail extends WordPackSummary {
  editVersion?: string;
  /** Included only for an owner's custom packs, alongside the version being confirmed. */
  scoreCount?: number;
  words: WordItem[];
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  plan: UserPlan;
}

export interface RoomSummary {
  id: string;
  slug: string;
  name: string;
  hasPasscode: boolean;
  rankingApiEnabled: boolean;
  webhookProvider: WebhookProvider | null;
  /** Opaque destination version, present only in the owner's linked room details. */
  webhookVersion?: string;
  webhookEnabled: boolean;
  webhookUrlHint: string | null;
  webhookChannelLabel: string | null;
  webhookWorkspaceName: string | null;
  notifyConfig: NotifyConfig;
  memberCount: number;
  totalPlays: number;
  createdAt: number;
}

export interface IntegrationAvailability {
  slack: boolean;
  discord: boolean;
  teamsApp: boolean;
  teamsAppInstallUrl: string | null;
}

export interface TeamsLinkCodeResponse {
  code: string;
  command: string;
  expiresAt: number;
  installUrl: string;
}

export interface RoomPublicInfo {
  id: string;
  slug: string;
  name: string;
  hasPasscode: boolean;
  packs: WordPackSummary[];
  weekKey?: string;
  weeklyTotalKeys: number;
  memberCount: number;
}

export interface RoomMemberInfo {
  id: string;
  nickname: string;
  linkedUserId: string | null;
  training: RoomTraining;
}

export interface RoomTraining {
  unavailable?: true;
  bestGrade: number | null;
  bestDan?: number;
  passes: { examId: string; guided: boolean }[];
  notification: { provider: WebhookProvider; target: string } | null;
}

export interface TrainingPass {
  examId: string;
  correctKeys: number;
  missKeys: number;
  guided: boolean;
  notifyTarget?: string;
}

export type TrainingReceipt = "saved" | "upgraded" | "known" | "sent" | "skipped" | "failed";

export interface WordPlayLog {
  wordId: string;
  completedAtMs: number;
  correctKeys: number;
  missKeys: number;
  completed: boolean;
}

export interface ScoreSubmissionPayload {
  sessionId: string;
  submissionId?: string;
  durationMs: number;
  correctKeys: number;
  missKeys: number;
  completedWords: number;
  missKeyCounts: Record<string, number>;
  wordLogs: WordPlayLog[];
}

export interface ScoreResultData {
  id: string;
  score: number;
  rankGrade: RankGrade;
  keysPerSec: number;
  wpm: number;
  accuracy: number;
  correctKeys: number;
  missKeys: number;
  completedWords: number;
  /** The saved score's JST week. Local practice results have no ranking. */
  weekKey?: string;
  /** The Worker's current JST week when returning this receipt, including on a retry. */
  serverWeekKey?: string;
  weeklyRank: number;
  allTimeRank: number;
  isPersonalBest: boolean;
  personalBestDiff: number | null;
  isNewWeeklyLeader: boolean;
  notifiedReason: string | null;
}

export interface RankingEntry {
  rank: number;
  memberId: string;
  nickname: string;
  score: number;
  rankGrade: RankGrade;
  keysPerSec: number;
  accuracy: number;
  completedWords: number;
  achievedAt: number;
}

export interface GrowthEntry {
  memberId: string;
  nickname: string;
  previousBest: number;
  currentBest: number;
  improvement: number;
  improvementPct: number;
}

export interface RoomRankingResponse {
  weekKey: string;
  packId: string;
  packTitle: string;
  weeklyRanking: RankingEntry[];
  allTimeRanking: RankingEntry[];
  weeklyGrowth: GrowthEntry[];
  weeklyTotalKeys: number;
  weeklyTotalPlays: number;
}

export type InputMethod = "roman" | "kana";

export interface OpenStart {
  method: InputMethod;
  revision: string;
  firstWordId: string;
}

export interface OpenSession extends OpenStart {
  sessionId: string;
  startedAt: number;
  seed: number;
}

export type OpenSubmission = Omit<ScoreSubmissionPayload, "missKeyCounts"> & {
  nickname: string;
  playerToken?: string;
  submissionId: string;
  shareOnX: boolean;
  /** Older forms disclosed both periods. A paused form explicitly excludes weekly notices. */
  shareWeeklyOnX?: boolean;
  method: InputMethod;
};

export interface OpenBest {
  rank: number;
  score: number;
  method: InputMethod;
  isThisScore: boolean;
}

export interface OpenReceipt {
  playerId: string;
  playerToken: string;
  nickname: string;
  result: Omit<ScoreResultData, "weeklyRank" | "allTimeRank" | "isNewWeeklyLeader" | "notifiedReason"> & {
    topic: string;
    method: InputMethod;
    weekKey: string;
    serverWeekKey: string;
  };
  weeklyBest: OpenBest;
  allTimeBest: OpenBest;
}

export interface OpenRankingResponse {
  topic: string;
  weekKey: string;
  weeklyRanking: (RankingEntry & { method: InputMethod })[];
  allTimeRanking: (RankingEntry & { method: InputMethod })[];
  weeklyTotalKeys: number;
  weeklyTotalPlays: number;
  weeklyTotalPlayers: number;
  allTimeTotalPlayers: number;
  allTimeTotalKeys: number;
}

export interface OpenScoreSubmitResponse {
  result: ScoreResultData;
  playerId: string;
  playerToken: string;
  nickname: string;
  ranking: OpenRankingResponse;
}
