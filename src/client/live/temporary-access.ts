import { LIVE_HEARTBEAT, TEMP_LIFETIME } from "../../shared/room-live";

export function randomLiveId() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map(v => v.toString(16).padStart(2, "0")).join("");
}

type Access = { guest: string; host?: string; pending?: string; until: number; retryAt?: number };
export type TempDeadline = { expiresAt: number; now: number };
export type TempTicket = { ticket: string; nextHost?: string; usedPending?: boolean } & Partial<TempDeadline>;

const prefix = "dakenbu_temporary_";
const page = new Map<string, Access>();

function stored(key: string): Access | undefined {
  try {
    const data: Access = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (Number.isFinite(data?.until) && data.until > Date.now() && /^[a-f0-9]{32}$/.test(data.guest)) return data;
  } catch { /* Missing, damaged or disabled session storage. */ }
}

// Navigating away can miss a closure message. Clean up other invitations
// too, without touching credentials for ordinary rooms.
function prune() {
  for (const [id, data] of page) if (data.until <= Date.now()) page.delete(id);
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix) && !stored(key)) sessionStorage.removeItem(key);
    }
  } catch { /* The tab can still play with its in-memory credentials. */ }
}

// Store only room-scoped credentials. In particular do not use the regular
// room membership cache, history.state, URL, saved name or account cookie.
function read(id: string) {
  // A failed write can leave an older host credential in sessionStorage.
  // Prefer the newer, staged value while this page is still open.
  return page.get(id) ?? stored(prefix + id);
}

export class TemporaryAccess {
  private readonly id: string;
  private data: Access;
  canReload = false;

  constructor(id: string, host?: string, deadline?: TempDeadline, requestedAt = Date.now()) {
    prune();
    this.id = id;
    this.data = (!host && read(id)) || { guest: randomLiveId(), host, until: Date.now() + TEMP_LIFETIME };
    if (deadline) this.shorten(deadline.expiresAt, deadline.now, requestedAt);
    this.store();
  }

  get proof() {
    const { guest, host, pending } = this.data;
    return { guest, host, pending };
  }

  private store() {
    if (this.data.until <= Date.now()) return this.forget();
    try {
      sessionStorage.setItem(prefix + this.id, JSON.stringify(this.data));
      this.canReload = true;
      page.delete(this.id);
    } catch {
      this.canReload = false;
      page.set(this.id, this.data);
      try { sessionStorage.removeItem(prefix + this.id); } catch { /* storage unavailable */ }
    }
  }

  // Only shorten the original lifetime. Subtract server timestamps so a
  // device with the wrong wall clock still uses the remaining duration.
  private shorten(expiresAt: number, now: number, requestedAt: number) {
    const until = requestedAt + Math.max(0, expiresAt - now);
    if (!(until < this.data.until)) return false;
    this.data.until = until;
    return true;
  }

  limit(expiresAt: number, now: number) {
    if (this.shorten(expiresAt, now, Date.now())) this.store();
  }

  // Only a departing, authenticated host leaves this short-lived hint.
  // It is never sent to the server and never grants any role.
  leavingPage() {
    if (!this.data.host || !this.canReload) return;
    this.data.retryAt = Date.now() + LIVE_HEARTBEAT * 2 + 1000;
    this.store();
  }

  reloadRetryDelay() {
    const { retryAt } = this.data;
    if (retryAt === undefined) return;
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    const delay = retryAt - Date.now();
    if (navigation?.type === "reload" && delay > 0 && delay <= LIVE_HEARTBEAT * 2 + 1000) {
      // Another reload destroys this page's timer. Keep the original
      // deadline in the tab until authentication, without extending it.
      return delay;
    }
    delete this.data.retryAt;
    this.store();
  }

  stage(ticket: TempTicket, requestedAt = Date.now()) {
    const shortened = ticket.expiresAt !== undefined && ticket.now !== undefined &&
      this.shorten(ticket.expiresAt, ticket.now, requestedAt);
    if (ticket.nextHost) {
      if (ticket.usedPending) this.data.host = this.data.pending;
      this.data.pending = ticket.nextHost;
    }
    if (shortened || ticket.nextHost) this.store();
  }

  confirm(owner: boolean) {
    const hadRetry = this.data.retryAt !== undefined;
    delete this.data.retryAt;
    if (owner && this.data.pending) this.data.host = this.data.pending;
    else if (!owner && (this.data.host || this.data.pending)) delete this.data.host;
    else if (!hadRetry) return;
    delete this.data.pending;
    this.store();
  }

  forget() {
    page.delete(this.id);
    try { sessionStorage.removeItem(prefix + this.id); } catch { /* storage unavailable */ }
  }
}
