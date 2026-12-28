import type { CupConfig } from "../../shared/cup";
import type { ExchangeConfig } from "../../shared/exchange";
import { LIVE_HEARTBEAT, TEMP_LIFETIME } from "../../shared/room-live";
import type { Admission, EntryRoute } from "../../shared/temporary-entry";
import { randomRequestId as randomLiveId } from "../lib/request-id";

export { randomLiveId };

type Access = {
  guest: string; host?: string; pending?: string; until: number; retryAt?: number;
  route?: EntryRoute; applied?: boolean; linkFirst?: true;
};
export type TempDeadline = { expiresAt: number; now: number; guest?: string };
export type TempTicket = { ticket: string; nextHost?: string; usedPending?: boolean } & Partial<TempDeadline>;

const prefix = "dakenbu_temporary_";
const page = new Map<string, Access>();
// sessionStorage can be copied into another tab. This document-local
// permission cannot. Only a reload of the departing host gets an exception.
const directing = new Map<string, number>();

function stored(key: string, unavailable?: Access): Access | undefined {
  let raw: string | null;
  try { raw = sessionStorage.getItem(key); } catch { return unavailable; }
  try {
    const data: Access = JSON.parse(raw ?? "null");
    if (Number.isFinite(data?.until) && data.until > Date.now() && /^[a-f0-9]{32}$/.test(data.guest)) return data;
  } catch { /* Damaged session storage. */ }
}

// Navigating away can miss a closure message. Clean up other invitations
// too, without touching credentials for ordinary rooms.
function prune() {
  for (const [id, until] of directing) if (until <= Date.now()) directing.delete(id);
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

export function canRememberEntry() {
  try {
    sessionStorage.setItem(prefix + "check", "1");
    sessionStorage.removeItem(prefix + "check");
    return true;
  } catch { return false; }
}

export function currentHostRoom() {
  prune();
  const ids = [...page.keys()];
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) ids.push(key.slice(prefix.length));
  } catch { /* In-memory entries are still available. */ }
  let latest: string | undefined;
  let until = 0;
  for (const id of ids) {
    if (!/^[\w-]{22}$/.test(id)) continue;
    const access = read(id);
    if (access?.host && access.until > until) {
      latest = id;
      until = access.until;
    }
  }
  return latest;
}

// Keep the invitation preference and any public match settings with their
// receipt. Recovery sends only the key. Never save the passphrase.
const receiptKey = "dakenbu_live_receipt";
type MatchSettings = ExchangeConfig & { packId: string };
type CupSettings = CupConfig & { packId: string };
let pending: { key: string; until: number; linkFirst?: true; exchange?: MatchSettings; cup?: CupSettings } | undefined;
let memoryOnly = false;
export function rememberCreation(key?: string, linkFirst = false, exchange?: MatchSettings, cup?: CupSettings) {
  pending = key ? { key, until: Date.now() + TEMP_LIFETIME, linkFirst: linkFirst || undefined, exchange, cup } : undefined;
  try {
    if (pending) sessionStorage.setItem(receiptKey, JSON.stringify(pending));
    else sessionStorage.removeItem(receiptKey);
    memoryOnly = false;
  } catch { memoryOnly = true; }
  return pending;
}

export function pendingCreation() {
  // A different document in this tab may have resolved the receipt
  // while this page was in the browser's back/forward cache.
  try {
    if (!memoryOnly) pending = JSON.parse(sessionStorage.getItem(receiptKey) ?? "null");
  } catch { /* Keep the receipt on this page. */ }
  if (pending && typeof pending.key === "string" && /^[a-f0-9]{32}$/.test(pending.key) &&
      Number.isFinite(pending.until) && pending.until > Date.now()) return pending;
  rememberCreation();
}

export class TemporaryAccess {
  private readonly id: string;
  private data: Access;
  canReload = false;

  constructor(id: string, host?: string, deadline?: TempDeadline, requestedAt = Date.now(), linkFirst = false) {
    prune();
    this.id = id;
    this.data = (!host && read(id)) || { guest: deadline?.guest ?? randomLiveId(), host, until: Date.now() + TEMP_LIFETIME };
    if (host && linkFirst) this.data.linkFirst = true;
    if (deadline) this.shorten(deadline.expiresAt, deadline.now, requestedAt);
    if (host) this.allowHost();
    this.store();
  }

  static hasAdmission(id: string) {
    prune();
    const access = read(id);
    return !!access && (!!access.host || !!access.applied);
  }

  // A successful phrase check alone is not a reason to enter a closed
  // recruitment. Preserve a submitted name's proof, including while the
  // server's acknowledgement is still outstanding. Never store the name.
  recordApplication(applied: boolean) {
    if (this.data.host || !this.data.route || !!this.data.applied === applied) return;
    this.data.applied = applied;
    this.store();
  }

  discardDraft() {
    if (!this.data.host && this.data.route && !this.data.applied) this.forget();
  }

  // Another document in this same tab can rotate the key while a page
  // is cached. Do not reconnect with an obsolete proof or overwrite a
  // replacement participant's credentials with this page's state.
  restorePage() {
    if (!this.canReload) return true;
    const latest = stored(prefix + this.id, this.data);
    if (!latest || latest.guest !== this.data.guest || !!latest.applied !== !!this.data.applied) {
      // The reload's pagehide handler must not write a retry hint using
      // the obsolete host key.
      this.requireHostConfirmation();
      return false;
    }
    this.data = { ...latest, until: Math.min(this.data.until, latest.until) };
    if (!this.data.host) this.requireHostConfirmation();
    return true;
  }

  private allowHost() {
    if (this.data.host) directing.set(this.id, this.data.until);
  }

  requireHostConfirmation() {
    directing.delete(this.id);
  }

  needsHostConfirmation() {
    if (!this.data.host || directing.has(this.id)) return false;
    if (!this.reloadRetryDelay()) return true;
    this.allowHost();
    return false;
  }

  get proof() {
    const { guest, host, pending } = this.data;
    return { guest, host, pending };
  }

  get route() { return this.data.route ?? "link"; }
  get linkFirst() { return this.data.linkFirst === true; }

  grant(info: Admission, route: EntryRoute, requestedAt: number) {
    // Returning through a board code must not replace a name, seat or
    // host role already authenticated for this room in this tab.
    if (!this.data.host && (!this.data.route || route === "passcode")) {
      this.data.guest = info.guest;
    }
    this.data.route = route;
    this.shorten(info.expiresAt, info.now, requestedAt);
    this.store();
  }

  resetEntry() {
    this.data = { guest: randomLiveId(), until: this.data.until };
    this.store();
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
    if (!this.data.host || !this.canReload || !directing.has(this.id) || this.data.retryAt !== undefined) return;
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
    if (owner) this.allowHost();
    else this.requireHostConfirmation();
    const hadRetry = this.data.retryAt !== undefined;
    delete this.data.retryAt;
    if (owner && this.data.pending) this.data.host = this.data.pending;
    else if (!owner && (this.data.host || this.data.pending)) {
      // The socket still authenticated this guest. A former host may
      // already have a name and scores in the room, just like an invitee.
      this.data.route ??= "link";
      delete this.data.host;
      delete this.data.linkFirst;
    }
    else if (!hadRetry) return;
    delete this.data.pending;
    this.store();
  }

  forget() {
    directing.delete(this.id);
    page.delete(this.id);
    try { sessionStorage.removeItem(prefix + this.id); } catch { /* storage unavailable */ }
  }
}
