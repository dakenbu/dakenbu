import type { MatchView, RequestBody, Ticket } from "../../shared/karuta";

export type Status = {
  view?: MatchView;
  code?: string;
  busy?: boolean;
  message?: string;
  stopped?: boolean;
};

// One owner per screen. Superseded polls and responses after closing are ignored.
export function connect(joinCode: string | undefined, update: (status: Status) => void) {
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
  let code = joinCode ?? "";
  let view: MatchView | undefined;
  let current: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let queued: RequestBody | undefined;
  let closed = false;
  let busy = false;

  function stop() {
    closed = true;
    queued = undefined;
    current?.abort();
    clearTimeout(timer);
  }

  // Network recovery and the button may both fire. Only consume a pending
  // retry or poll once, and leave in-flight submissions alone.
  function reconnect() {
    if (queued) void send(queued);
  }

  function schedule(next: RequestBody) {
    queued = next;
    timer = setTimeout(reconnect, 1000);
  }

  async function send(body: RequestBody) {
    if (closed) return;
    queued = undefined;
    clearTimeout(timer);
    current?.abort();
    const request = current = new AbortController();
    const timeout = setTimeout(() => request.abort(), 5000);
    const sync = (): RequestBody => ({ op: "sync", code, key });
    try {
      const response = await fetch("/api/karuta", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: request.signal, cache: "no-store", redirect: "error",
      });
      if (closed || current !== request) return;
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        stop();
        update({ stopped: true, message: response.status === 429 ? "時間をおいてから作成してください。"
          : "試合に入れません。コードと空席を確認してください。期限切れの場合は新しい試合を作ってください。" });
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (closed || current !== request) return;
      if (request.signal.aborted) throw new Error();
      if (body.op === "issue") {
        const ticket: Ticket = data;
        code = ticket.code;
        void send({ op: "create", key, ...ticket });
        return;
      }
      view = data as MatchView;
      busy = false;
      update({ view, code });
      if (view.phase === "finished") stop();
      else schedule(sync());
    } catch {
      if (closed || current !== request) return;
      busy = true;
      schedule(body.op === "answer" ? sync() : body);
      update({ view, code: view ? code : undefined, busy, message: "再接続中です。自動で再試行します。" });
    } finally {
      clearTimeout(timeout);
    }
  }

  void send(code ? { op: "join", code, key } : { op: "issue", key });
  return {
    stop,
    reconnect,
    answer(round: number, answer: string) {
      if (closed || busy || view?.phase !== "playing" || view.results.length + 1 !== round) return;
      busy = true;
      update({ view, busy });
      void send({ op: "answer", code, key, round, answer });
    },
  };
}
