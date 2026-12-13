export type UserPlan = "free" | "pro";
export type WebhookProvider = "slack" | "discord" | "teams";

export function webhookProvider(value?: string): WebhookProvider | null {
  return value === "slack" || value === "discord" || value === "teams" ? value : null;
}
export type PackVisibility = "preset" | "private" | "public";
export type RankGrade = "S+" | "S" | "A" | "B" | "C" | "D";

export interface NotifyConfig {
  onNewLeader: boolean;
  onPersonalBest: boolean;
  onNewPack: boolean;
  onWeeklyDigest: boolean;
  onEveryPlay: boolean;
}

export const DEFAULT_NOTIFY_CONFIG: NotifyConfig = {
  onNewLeader: true,
  onPersonalBest: true,
  onNewPack: true,
  onWeeklyDigest: false,
  onEveryPlay: false,
};

export interface WordItem {
  id: string;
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
  webhookProvider: WebhookProvider | null;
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
}

export interface RoomPublicInfo {
  id: string;
  slug: string;
  name: string;
  hasPasscode: boolean;
  packs: WordPackSummary[];
  weeklyTotalKeys: number;
  memberCount: number;
}

export interface RoomMemberInfo {
  id: string;
  nickname: string;
  linkedUserId: string | null;
}

export interface WordPlayLog {
  wordId: string;
  completedAtMs: number;
  correctKeys: number;
  missKeys: number;
  completed: boolean;
}

export interface ScoreSubmissionPayload {
  sessionId: string;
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
