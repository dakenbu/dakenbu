import type { TournamentCommand, TournamentCreation, TournamentListResponse, TournamentResponse, TournamentSession } from "../../shared/tournament";
import type { LiveCommand, LiveReply } from "../../shared/tournament/live";

export type Disconnect = "signed-out" | "wrong-user" | "closed" | "replaced";

// A definitive HTTP response can arrive before the socket is notified.
// Pending operations and temporary failures never invalidate a credential.
export function disconnectReason(reply: LiveReply): Disconnect | undefined {
  if (reply.status === "closed") return "closed";
  if (reply.status !== "denied") return;
  if (reply.reason === "login-required") return "signed-out";
  if (reply.reason === "wrong-user" || reply.reason === "replaced") return reply.reason;
}

const api = "/api/tournaments";
const headers = { "Content-Type": "application/json" };
const privacy: RequestInit = {
  credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", redirect: "error",
};

function request(path: string, signal: AbortSignal, input?: object, timeout = 15000) {
  return fetch(path, {
    ...privacy,
    ...(input && { method: "POST", headers, body: JSON.stringify(input) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
}

export function sameLogin(a: TournamentSession, b: TournamentSession) {
  return a.userId === b.userId && a.sessionId === b.sessionId;
}

export async function tournamentSession(signal: AbortSignal): Promise<TournamentSession> {
  const res = await request("/api/auth/tournament-session", signal);
  if (res.status === 401) return { userId: null, sessionId: null };
  if (!res.ok) throw new Error("unconfirmed");
  const data = await res.json() as TournamentSession;
  if (data?.userId === null && data.sessionId === null) return data;
  if (typeof data?.userId === "string" && data.userId && typeof data.sessionId === "string" && data.sessionId) return data;
  throw new Error("unconfirmed");
}

export class ManagementError extends Error {
  status: number;
  constructor(status: number, creating = false) {
    super(status === 401 ? "もう一度ログインしてください。" :
      status === 403 ? "大会を運営するには、申請と打鍵部の承認が必要です。" :
      status === 404 ? "この大会は開けません。閲覧期限またはログインしたアカウントをご確認ください。" :
      status === 409 && creating ? "大会を作成できませんでした。ページを再読み込みし、ログイン中のアカウントを確認してください。" :
      status === 409 ? "別の画面で変更がありました。最新の内容を確認してください。" :
      status === 400 ? "入力内容を確認してください。" : "処理の結果を確認できません。最新の状態を読み直してください。");
    this.status = status;
  }
}

export async function management(signal: AbortSignal, id?: string, input?: TournamentCreation | TournamentCommand) {
  const res = await request(id ? api + "/" + encodeURIComponent(id) : api, signal, input);
  if (!res.ok) throw new ManagementError(res.status, !id && !!input);
  const data = await res.json() as TournamentResponse | TournamentListResponse | { ok: true } | { editSaved: true };
  if (id && input && "op" in input && input.op === "editMatch" &&
      data && "editSaved" in data && data.editSaved === true) return data;
  if (input && "op" in input && input.op === "delete") {
    if (data && "ok" in data && data.ok === true) return data;
  } else if (data && "now" in data && Number.isFinite(data.now)) {
    if (!id && !input && "tournaments" in data && Array.isArray(data.tournaments)) return data;
    if ((id || input) && "tournament" in data && data.tournament?.id && (!id || data.tournament.id === id)
      && Array.isArray(data.tournament.matches)) return data;
  }
  throw new ManagementError(503);
}

// Only this request can pair the D1 sample with a local send time.
export const localSeatExpiry = Symbol("localSeatExpiry");

export async function live(input: LiveCommand, signal: AbortSignal): Promise<LiveReply> {
  // Leave time to query a lost return and authenticate the socket before
  // the ten-second lobby reservation expires.
  const urgent = input.action === "ticket" || input.action === "return" || input.action === "return-status";
  const sentAt = Date.now();
  const res = await request(api + "/live", signal, input, urgent ? 2500 : 15000);
  if (res.status === 429) return { status: "denied", reason: "throttled" };
  const data = await res.json() as LiveReply;
  if (!data || typeof data.status !== "string") throw new Error("unconfirmed");
  if (!res.ok && !["denied", "closed", "pending"].includes(data.status)) throw new Error("unconfirmed");
  if (!["denied", "pending", "opened", "login", "admitted", "info", "seated", "ticket", "scores", "ok", "closed"].includes(data.status)) {
    throw new Error("unconfirmed");
  }
  if (data.status === "seated" && typeof data.checkedAt === "number" &&
    Number.isSafeInteger(data.checkedAt) && Number.isSafeInteger(data.expiresAt)) {
    // Count from send, so transit and any subsequent login check consume
    // time. A retry uses its own send time and its own fresh D1 sample.
    const remaining = Math.max(0, data.expiresAt - data.checkedAt);
    return Object.assign(data, { [localSeatExpiry]: sentAt + remaining });
  }
  return data;
}

// Retain only the fields needed to check the original operation. Never
// repeat an opening, application, password or irreversible action on error.
export function statusCommand(input: LiveCommand): LiveCommand | undefined {
  switch (input.action) {
    case "open": {
      const { tournamentId, matchId, generation, operationId, controlProof } = input;
      return { action: "open-status", tournamentId, matchId, generation, operationId, controlProof };
    }
    case "takeover": return { ...input, action: "takeover-status" };
    case "apply": {
      const { tournamentId, matchId, generation, screenProof, receipt, operationId, returnProof } = input;
      return { action: "apply-status", tournamentId, matchId, generation, screenProof, receipt, operationId, returnProof };
    }
    case "return": return { ...input, action: "return-status" };
    case "start": case "close": case "retry": case "abort": {
      const { tournamentId, matchId, generation, role, controlGeneration, controlProof, operationId } = input;
      return {
        action: "operation-status", tournamentId, matchId, generation, role, controlGeneration, controlProof, operationId,
        operation: input.action,
        ...(input.action === "close" && { phase: input.phase }),
        ...("choice" in input && { choice: input.choice }),
      };
    }
    default: return input.action.endsWith("-status") ? input : undefined;
  }
}

export function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function perform(input: LiveCommand, signal: AbortSignal, checking: () => void) {
  const status = statusCommand(input);
  let command = input;
  let limit: LiveReply | undefined;
  let backoff = 1000;
  for (;;) {
    let delay = 1000;
    try {
      const reply = await live(command, signal);
      signal.throwIfAborted();
      if (!status) return reply;
      if (command.action === "apply" && reply.status === "denied" &&
        (reply.reason === "consumed" || reply.reason === "expired")) {
        // A transparent HTTP replay can arrive after the receipt expired.
        // A prior success is still recoverable during first connection.
        // Query only that operation, without resending the form.
        command = status;
        checking();
        continue;
      }
      // Looking up an unaccepted opening or application invalidates its
      // operation or receipt. A delayed cancellation can report the
      // opening limit during a lookup. Actual success, closure and auth win.
      if (limit && reply.status === "denied" &&
        ((input.action === "open" && reply.reason === "changed") ||
          (input.action === "apply" && reply.reason === "expired"))) return limit;
      if (reply.status === "denied" && reply.reason === "throttled") {
        if (command === input || command.action === "open-status") limit = reply;
        // A 429 may apply to a transparent replay of an accepted command.
        // Back off and query the same operation, even on the first reply.
        // Never repeat the form, passcode, or original command.
        delay = backoff;
        backoff = Math.min(5000, backoff * 2);
      } else {
        if (reply.status !== "pending") return reply;
        delay = Math.min(5000, Math.max(250, reply.retryMs || 1000));
        backoff = 1000;
      }
    } catch (error) {
      if (signal.aborted || !status) throw error;
    }
    checking();
    await pause(delay, signal);
    command = status;
  }
}

const messages: Record<string, string> = {
  "wrong-passcode": "合言葉が違います。確認してもう一度入力してください。",
  "wrong-user": "アカウントが変わりました。元の席には戻れません。",
  "login-required": "もう一度ログインしてください。",
  "invalid-name": "表示名を確認してください。",
  owner: "運営者は進行画面の「自分も打つ」から申し込んでください。",
  replaced: "別の画面に権限が移りました。",
  expired: "期限が過ぎました。",
  invalid: "この操作はできません。最新の状態をご確認ください。",
  full: "定員に達しました。運営者にご確認ください。",
  occupied: "その打順にはすでに選手がいます。別の打順を選んでください。",
  changed: "名簿や受付の条件が変わりました。もう一度確認してください。",
  conflict: "別の操作が先に行われました。最新の状態をご確認ください。",
  throttled: "操作が集中しています。少し待ってからもう一度お試しください。",
};

export function refusal(reply: LiveReply, action?: LiveCommand["action"]) {
  if (reply.status === "denied" && reply.reason === "throttled" && action === "open") {
    return "開室できませんでした。開室または確認の途中で、開室数か操作回数が上限に達しました。少し待ってから最新の状態をご確認ください。";
  }
  if (reply.status === "closed") return "この試合のルームは閉じました。";
  if (reply.status === "pending") return "接続を確認中です。少し待ってからもう一度お試しください。";
  if (reply.status === "denied" && Object.hasOwn(messages, reply.reason)) return messages[reply.reason];
  return "操作を完了できません。最新の状態をご確認ください。";
}
