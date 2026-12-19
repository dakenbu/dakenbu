import type {
  AuthUser,
  IntegrationAvailability,
  NotifyConfig,
  OpenRankingResponse,
  OpenScoreSubmitResponse,
  RoomMemberInfo,
  RoomPublicInfo,
  RoomRankingResponse,
  RoomSummary,
  ScoreResultData,
  ScoreSubmissionPayload,
  TeamsLinkCodeResponse,
  TrainingPass,
  TrainingReceipt,
  WordItem,
  WordPackDetail,
} from "../../shared/types";
import type { ChallengeId } from "../../shared/challenges";

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    credentials: "include",
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new ApiError(data.error || `エラーが発生しました (${res.status})`, res.status);
  }
  return data;
}

export const api = {
  // Auth
  getMe: () => request<{ user: AuthUser | null; googleEnabled: boolean }>("/api/auth/me"),
  register: (payload: { email: string; name: string; password: string }) =>
    request<{ pendingVerification: true; email: string } | { user: AuthUser }>(
      "/api/auth/register",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  verifyEmail: (payload: { token: string; password: string }) =>
    request<{ user: AuthUser }>("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  login: (payload: { email: string; password: string }) =>
    request<{ user: AuthUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  deleteAccount: (payload?: { password?: string }) =>
    request<{ ok: boolean }>("/api/auth/account", {
      method: "DELETE",
      body: JSON.stringify(payload ?? {}),
    }),

  // Demo
  getDemoPacks: () => request<{ packs: WordPackDetail[] }>("/api/demo/packs"),

  // Admin Rooms
  listRooms: () => request<{ rooms: RoomSummary[] }>("/api/rooms"),
  createRoom: (payload: { name: string; passcode?: string }) =>
    request<{ room: RoomSummary }>("/api/rooms", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getRoomDetail: (roomId: string) =>
    request<{
      room: RoomSummary & { rankingKeyVersion: string | null };
      packs: WordPackDetail[];
      integrations: IntegrationAvailability;
    }>(`/api/rooms/${roomId}`),
  updateRoom: (
    roomId: string,
    payload: { name?: string; passcode?: string | null; rankingKeyVersion?: string | null; notifyConfig?: NotifyConfig },
  ) =>
    request<{ ok: boolean }>(`/api/rooms/${roomId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  changeRankingKey: (roomId: string, command: { action: "issue" } | { action: "rotate" | "revoke"; version: string }) =>
    request<{ key: string | null; version: string | null }>(`/api/rooms/${roomId}/ranking-key`, {
      method: "POST", body: JSON.stringify(command),
    }),
  deleteRoom: (roomId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${roomId}`, { method: "DELETE" }),

  // Webhook & Teams App
  saveWebhook: (roomId: string, payload: { url?: string; enabled?: boolean; remove?: boolean }) =>
    request<{
      ok: boolean;
      webhook: { provider: string; urlHint: string; enabled: boolean } | null;
    }>(`/api/rooms/${roomId}/webhook`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  createTeamsLinkCode: (roomId: string) =>
    request<TeamsLinkCodeResponse>(`/api/rooms/${roomId}/teams-link-code`, { method: "POST" }),
  testWebhook: (roomId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${roomId}/webhook/test`, { method: "POST" }),
  sendWeeklyDigest: (roomId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${roomId}/webhook/digest`, { method: "POST" }),

  // Custom Packs
  createPack: (
    roomId: string,
    payload: {
      title: string;
      description?: string;
      isActive?: boolean;
      notifyOnCreate?: boolean;
      words: Array<{ display: string; reading: string; hint?: string | null }>;
    },
  ) =>
    request<{ packId: string }>(`/api/rooms/${roomId}/packs`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updatePack: (
    roomId: string,
    packId: string,
    payload: {
      title: string;
      description?: string;
      isActive?: boolean;
      words: Array<{ display: string; reading: string; hint?: string | null }>;
    },
  ) =>
    request<{ ok: boolean }>(`/api/rooms/${roomId}/packs/${packId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deletePack: (roomId: string, packId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${roomId}/packs/${packId}`, { method: "DELETE" }),

  // Public / Student Room Play
  getRoomPublic: (slug: string) => request<{ room: RoomPublicInfo }>(`/api/r/${slug}`),
  joinRoom: (
    slug: string,
    payload: { nickname: string; anonymousToken?: string; passcode?: string },
  ) =>
    request<{ member: RoomMemberInfo; anonymousToken: string }>(`/api/r/${slug}/join`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getPackWords: (slug: string, packId: string) =>
    request<{ pack: { id: string; title: string; description: string }; words: WordItem[] }>(
      `/api/r/${slug}/packs/${packId}/words`,
    ),
  saveTrainingPass: (slug: string, payload: TrainingPass & { anonymousToken: string }) =>
    request<{ status: TrainingReceipt }>(`/api/r/${slug}/training/passes`, {
      method: "POST", keepalive: true, body: JSON.stringify(payload),
    }),
  startSession: (slug: string, payload: { anonymousToken: string; packId: string }) =>
    request<{ sessionId: string; startedAt: number }>(`/api/r/${slug}/sessions`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  submitScore: (slug: string, payload: ScoreSubmissionPayload & { anonymousToken: string }) =>
    request<{ result: ScoreResultData }>(`/api/r/${slug}/scores`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getRanking: (slug: string, packId?: string) => {
    const q = packId ? `?packId=${encodeURIComponent(packId)}` : "";
    return request<RoomRankingResponse>(`/api/r/${slug}/ranking${q}`);
  },

  // Open challenges
  startOpenSession: (topic: ChallengeId) =>
    request<{ sessionId: string; startedAt: number }>(`/api/open/${topic}/sessions`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  submitOpenScore: (
    topic: ChallengeId,
    payload: Omit<ScoreSubmissionPayload, "missKeyCounts"> & {
      nickname: string;
      playerToken?: string;
      shareOnX: boolean;
    },
  ) =>
    request<OpenScoreSubmitResponse>(`/api/open/${topic}/scores`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getOpenRanking: (topic: ChallengeId) =>
    request<OpenRankingResponse>(`/api/open/${topic}/ranking`),
};
