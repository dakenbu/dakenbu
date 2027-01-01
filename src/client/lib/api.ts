import type {
  AuthUser,
  IntegrationAvailability,
  NotifyConfig,
  OpenRankingResponse,
  OpenReceipt,
  OpenSession,
  OpenStart,
  OpenSubmission,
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
import { organizerStatuses, type OrganizerAccess, type OrganizerRequest } from "../../shared/tournament/organizer";
import { getJstWeekKey } from "../../shared/scoring";
import { DEFAULT_NOTIFY_CONFIG } from "../../shared/types";
import type { ChallengeId } from "../../shared/challenges";
import { validRanking, validReceipt, validStart } from "./open-result";

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function canRetryScore(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.status === 429;
}

async function request<T>(path: string, init?: RequestInit, fallbackMessage?: string, expectedStatus?: number): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    credentials: init?.credentials ?? "include",
  });

  const data = await res.json().catch(() => null) as T & { error?: string; code?: string } | null;
  if (!res.ok) {
    if (expectedStatus && (typeof data?.error !== "string" || !data.error)) throw new Error("unconfirmed");
    const code = data?.code ?? (data?.error ? undefined : "response_unreadable");
    throw new ApiError(data?.error || fallbackMessage || `エラーが発生しました (${res.status})`, res.status, code);
  }
  if (data === null || (expectedStatus && res.status !== expectedStatus)) throw new Error("unconfirmed");
  return data;
}

// Losing a response does not undo the operation. End the wait locally,
// but never report success on a truncated body or resend automatically.
async function requestChecked<T>(path: string, init: RequestInit, confirmed: (data: T) => boolean,
  fallback?: string, expectedStatus?: number,
) {
  const waitMs = 15_000;
  const deadline = performance.now() + waitMs;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (init.signal?.aborted) throw new Error("unconfirmed");
  init.signal?.addEventListener("abort", cancel, { once: true });
  const timer = globalThis.setTimeout(cancel, waitMs);
  const timeout = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("unconfirmed")), { once: true });
  });
  try {
    // Include the body in the deadline even when a stream ignores abort.
    // A delayed timer must not let a late success or error change the UI.
    const response = request<T>(path, { ...init, signal: controller.signal }, fallback, expectedStatus)
      .then(data => ({ data }), (error: unknown) => ({ error }));
    const result = await Promise.race([timeout, response]);
    if (controller.signal.aborted || performance.now() >= deadline) throw new Error("unconfirmed");
    if ("error" in result) throw result.error;
    if (!confirmed(result.data)) throw new Error("unconfirmed");
    return result.data;
  } finally {
    globalThis.clearTimeout(timer);
    init.signal?.removeEventListener("abort", cancel);
  }
}

function requestConfirmation(path: string, init: RequestInit) {
  return requestChecked<{ ok: boolean }>(path, init, data => data?.ok === true,
    "処理の完了を確認できませんでした。画面を更新してください。");
}

function resetPost(action: "request" | "confirm", body: object, signal: AbortSignal) {
  const receipt = action === "request" ? "accepted" : "ok";
  return requestChecked<Record<string, unknown>>(`/api/auth/password-reset/${action}`, {
    method: "POST", body: JSON.stringify(body), signal, credentials: "omit",
    cache: "no-store", referrerPolicy: "no-referrer", redirect: "error",
  }, data => data[receipt] === true && Object.keys(data).length === 1, undefined, action === "request" ? 202 : 200);
}

function sendNotification(roomId: string, kind: "test" | "digest", version?: string) {
  return requestConfirmation(`/api/rooms/${roomId}/webhook/${kind}`, {
    method: "POST", headers: version ? { "X-Webhook-Version": version } : {},
  });
}

// Automatic refreshes can arrive during play or while a score awaits a retry.
// Never replace a working view with an incomplete JSON response.
function hasRankings(data: RoomRankingResponse) {
  return typeof data?.weekKey === "string" && Number.isFinite(data.weeklyTotalKeys) &&
    Array.isArray(data.weeklyRanking) && Array.isArray(data.allTimeRanking);
}

// A browser clock slightly ahead of the Worker can request Monday's
// standings while the server still sees Sunday. Retry that GET once only.
async function readWeekly<T extends RoomRankingResponse>(
  path: string, confirmed: (data: T) => boolean,
) {
  const read = () => requestChecked<T>(path, {}, confirmed);
  const data = await read();
  if (data.weekKey < getJstWeekKey()) {
    await new Promise(resolve => globalThis.setTimeout(resolve, 2000));
    try {
      return await read();
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) throw err;
      // A validated first reply still supplies the all-time standings.
      // The views withhold last week's rows, totals and growth awards.
    }
  }
  return data;
}

function validPack(pack: WordPackDetail) {
  return typeof pack?.id === "string" && !!pack.id && typeof pack.title === "string" &&
    Array.isArray(pack.words) && pack.words.every(word => typeof word?.id === "string" &&
      typeof word.display === "string" && typeof word.reading === "string" && !!word.reading);
}

function validRoom(room: RoomSummary) {
  return typeof room?.id === "string" && /^[\w-]+$/.test(room.id) && typeof room.slug === "string" &&
    /^[\w-]+$/.test(room.slug) && typeof room.name === "string" && typeof room.hasPasscode === "boolean" &&
    Number.isInteger(room.memberCount) && Number.isInteger(room.totalPlays) && typeof room.webhookEnabled === "boolean" &&
    (Object.keys(DEFAULT_NOTIFY_CONFIG) as (keyof NotifyConfig)[]).every(key => typeof room.notifyConfig?.[key] === "boolean");
}

export const api = {
  // Auth
  getMe: (signal?: AbortSignal) => requestChecked<{ user: AuthUser | null; googleEnabled: boolean; passwordResetEnabled?: boolean }>(
    "/api/auth/me", { signal }, ({ user }) => user === null || (typeof user?.id === "string" && !!user.id &&
      typeof user.name === "string" && typeof user.email === "string")),
  requestPasswordReset: (email: string, signal: AbortSignal) => resetPost("request", { email }, signal),
  confirmPasswordReset: (payload: { email: string; token: string; password: string }, signal: AbortSignal) =>
    resetPost("confirm", payload, signal),
  register: (payload: { email: string; name: string; password: string }) =>
    requestChecked<{ pendingVerification: true; email: string }>(
      "/api/auth/register", { method: "POST", body: JSON.stringify(payload) },
      data => data.pendingVerification === true && typeof data.email === "string" &&
        !!data.email.trim() && data.email.trim().toLowerCase() === payload.email.trim().toLowerCase(),
      undefined, 202,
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
  logout: (signal?: AbortSignal) => requestConfirmation("/api/auth/logout", { method: "POST", signal }),
  deleteAccount: (payload?: { password?: string }) =>
    requestConfirmation("/api/auth/account", {
      method: "DELETE",
      body: JSON.stringify(payload ?? {}),
    }),

  // Demo
  getDemoPacks: (signal?: AbortSignal) => requestChecked<{ packs: WordPackDetail[] }>(
    "/api/demo/packs", { signal }, data => Array.isArray(data.packs) && data.packs.every(validPack)),

  // Tournament hosting is an account setting.
  organizerAccess: (signal: AbortSignal, command?: OrganizerRequest) =>
    requestChecked<OrganizerAccess>("/api/tournaments/organizer", {
      signal, credentials: "same-origin", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error",
      ...(command && { method: "POST", body: JSON.stringify(command) }),
    }, data => typeof data.userId === "string" && organizerStatuses.includes(data.status) &&
      (data.status === "none" ? data.applicationId === null : typeof data.applicationId === "string")),

  // Admin Rooms
  listRooms: (signal?: AbortSignal) => requestChecked<{ rooms: RoomSummary[] }>(
    "/api/rooms", { signal }, data => Array.isArray(data.rooms) && data.rooms.every(validRoom)),
  createRoom: (payload: { name: string; passcode?: string; createRequest: string }, signal?: AbortSignal) =>
    requestChecked<{ room: RoomSummary }>("/api/rooms", {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    }, data => validRoom(data.room) && data.room.name === payload.name && data.room.hasPasscode === !!payload.passcode),
  getRoomDetail: (roomId: string, signal?: AbortSignal) =>
    requestChecked<{
      room: RoomSummary & { rankingKeyVersion: string | null };
      packs: WordPackDetail[];
      integrations: IntegrationAvailability;
      notificationVersion: string;
    }>(`/api/rooms/${roomId}`, { signal }, data => validRoom(data.room) && data.room.id === roomId &&
      typeof data.notificationVersion === "string" && typeof data.integrations?.slack === "boolean" &&
      (data.room.rankingKeyVersion === null || typeof data.room.rankingKeyVersion === "string") &&
      Array.isArray(data.packs) && data.packs.every(validPack)),
  updateRoom: (
    roomId: string,
    payload: { name?: string; passcode?: string | null },
  ) =>
    requestConfirmation(`/api/rooms/${roomId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  changeRankingKey: (roomId: string, command: { action: "issue" } | { action: "rotate" | "revoke"; version: string }) =>
    requestChecked<{ key: string | null; version: string | null }>(`/api/rooms/${roomId}/ranking-key`, {
      method: "POST", body: JSON.stringify(command),
    }, data => command.action === "revoke" ? data.key === null && data.version === null
      : typeof data.key === "string" && !!data.key && typeof data.version === "string" && !!data.version),
  deleteRoom: (roomId: string) =>
    requestConfirmation(`/api/rooms/${roomId}`, { method: "DELETE" }),

  // Webhook & Teams App
  saveNotifications: (roomId: string, payload: {
    version: string; url?: string; enabled?: boolean; remove?: boolean; notifyConfig?: NotifyConfig;
  }) => requestConfirmation(`/api/rooms/${roomId}/notifications`, {
    method: "PUT", body: JSON.stringify(payload),
  }),
  createTeamsLinkCode: (roomId: string, version: string, signal?: AbortSignal) =>
    requestChecked<TeamsLinkCodeResponse>(`/api/rooms/${roomId}/teams-link-code`, {
      method: "POST", body: JSON.stringify({ version }), signal,
    }, data => typeof data?.code === "string" && !!data.code && typeof data.command === "string" && !!data.command &&
      typeof data.installUrl === "string" && !!data.installUrl && Number.isFinite(data.expiresAt)),
  testWebhook: (roomId: string, version?: string) => sendNotification(roomId, "test", version),
  sendWeeklyDigest: (roomId: string, version?: string) => sendNotification(roomId, "digest", version),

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
    requestChecked<{ packId: string }>(`/api/rooms/${roomId}/packs`, {
      method: "POST",
      body: JSON.stringify(payload),
    }, data => !!data?.packId),
  updatePack: (
    roomId: string,
    packId: string,
    payload: {
      editVersion?: string;
      title: string;
      description?: string;
      isActive?: boolean;
      words?: Array<{ display: string; reading: string; hint?: string | null }>;
    },
  ) =>
    requestConfirmation(`/api/rooms/${roomId}/packs/${packId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deletePack: (roomId: string, packId: string, editVersion: string, scoreCount: number) =>
    requestConfirmation(`/api/rooms/${roomId}/packs/${packId}`, {
      method: "DELETE", body: JSON.stringify({ editVersion, scoreCount }),
    }),

  // Public / Student Room Play
  getRoomPublic: (slug: string, signal?: AbortSignal) =>
    requestChecked<{ room: RoomPublicInfo }>(`/api/r/${slug}`, { signal }, data =>
      data?.room?.slug === slug && Number.isFinite(data.room.weeklyTotalKeys) && Array.isArray(data.room.packs) &&
      data.room.packs.every(pack => !!pack?.id && typeof pack.title === "string")),
  live: <T>(slug: string, operation: string, payload: object, signal?: AbortSignal) =>
    request<T>(`/api/r/${slug}/live/${operation}`, { method: "POST", body: JSON.stringify(payload), signal }),
  temporary: <T>(operation: string, payload: object, signal?: AbortSignal) =>
    request<T>(`/api/live/${operation}`, {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
      body: JSON.stringify(payload), signal,
    }),
  joinRoom: (
    slug: string,
    payload: { nickname: string; anonymousToken?: string; passcode?: string; joinRequest?: string; expectedNickname?: string },
    signal?: AbortSignal,
  ) =>
    requestChecked<{ member: RoomMemberInfo & { nicknameRevision?: number }; anonymousToken: string }>(`/api/r/${slug}/join`, {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    }, ({ member, anonymousToken }) => typeof anonymousToken === "string" && !!anonymousToken &&
      typeof member?.id === "string" && !!member.id && typeof member.nickname === "string" && !!member.nickname &&
      Array.isArray(member.training?.passes)),
  getPackWords: (slug: string, packId: string) =>
    requestChecked<{ pack: { id: string; title: string; description: string }; words: WordItem[] }>(
      `/api/r/${slug}/packs/${packId}/words`, {}, data =>
        data?.pack?.id === packId && typeof data.pack.title === "string" && Array.isArray(data.words) &&
        data.words.every(word => !!word?.id && typeof word.reading === "string" && typeof word.display === "string"),
    ),
  checkTrainingPass: async (slug: string, query: { anonymousToken: string; memberId: string; examId: string }, signal?: AbortSignal) => {
    const result = await requestChecked<{ memberId: string; examId: string; guided: boolean | null }>(
      `/api/r/${slug}/training/passes/check`,
      { method: "POST", body: JSON.stringify(query), signal, cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" },
      record => record.memberId === query.memberId && record.examId === query.examId &&
        (record.guided === null || typeof record.guided === "boolean"), undefined, 200);
    return result.guided;
  },
  // Check the receipt without cancelling the keepalive request on navigation.
  saveTrainingPass: (slug: string, payload: TrainingPass & { anonymousToken: string }) =>
    request<{ status: TrainingReceipt }>(`/api/r/${slug}/training/passes`, {
      method: "POST", keepalive: true, body: JSON.stringify(payload),
    }, undefined, 200).then(receipt => {
      if (!["saved", "known", "upgraded", "sent", "skipped", "failed"].includes(receipt.status)) {
        throw new Error("unconfirmed");
      }
      return receipt;
    }),
  startSession: (slug: string, payload: { anonymousToken: string; packId: string; firstWordId?: string }) =>
    request<{ sessionId: string; startedAt: number }>(`/api/r/${slug}/sessions`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  submitScore: (slug: string, payload: ScoreSubmissionPayload & { anonymousToken: string }) =>
    requestChecked<{ result: ScoreResultData }>(`/api/r/${slug}/scores`, {
      method: "POST",
      body: JSON.stringify(payload),
    }, data => !!data?.result?.id),
  getRanking: (slug: string, packId?: string) => {
    const q = packId ? `?packId=${encodeURIComponent(packId)}` : "";
    return readWeekly<RoomRankingResponse>(`/api/r/${slug}/ranking${q}`, data =>
      hasRankings(data) && !!data.packId && typeof data.packTitle === "string" && Array.isArray(data.weeklyGrowth));
  },

  // Open challenges. A receipt confirms one player's submission. Only a
  // separate GET can replace the two tables, including after a retry.
  startOpenSession: (topic: ChallengeId, start: OpenStart) =>
    requestChecked<OpenSession>(`/api/open/${topic}/v2/sessions`, {
      method: "POST", body: JSON.stringify(start),
    }, data => validStart(data, start)),
  submitOpenScore: (topic: ChallengeId, payload: OpenSubmission) =>
    requestChecked<OpenReceipt>(`/api/open/${topic}/v2/scores`, {
      method: "POST", body: JSON.stringify(payload),
    }, data => validReceipt(data, topic, payload)),
  getOpenRanking: (topic: ChallengeId) =>
    requestChecked<OpenRankingResponse>(`/api/open/${topic}/ranking`, {}, data => validRanking(data, topic)),
};
