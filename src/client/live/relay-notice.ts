import { EXCHANGE_TEAMS, type ExchangeTeam } from "../../shared/exchange";
import { RELAY_HANDOFF, RELAY_LEAD, relayTiming, type RelayView } from "../../shared/relay";
import { LIVE_CAPACITY } from "../../shared/room-live";

export type RunnerNotice = {
  id: string;
  team: ExchangeTeam;
  leg: number;
  teamSize: number;
  name: string;
  startsAt: number;
};

export function roomRunner(relay: RelayView) {
  const me = relay.me;
  if (!me?.ready || me.absent || me.seat !== "here") return;
  const { team, leg } = me;
  const name = relay.lineup[team]?.[leg - 1];
  if (!name) return;
  return { id: relay.id, team, leg, teamSize: relay.teamSize, name,
    startsAt: relayTiming(relay.firstStartsAt, leg).startsAt };
}

export function noticeSeconds(ms: number) {
  return ms > RELAY_HANDOFF && ms <= RELAY_LEAD ? Math.ceil(ms / 1000) : 0;
}

export const noticeKey = ({ id, startsAt, team, leg }: Pick<RunnerNotice, "id" | "startsAt" | "team" | "leg">) =>
  JSON.stringify([id, startsAt, team, leg]);

const noticePrefix = "relay-notice:";

function validNoticeKey(key: string) {
  const slot = JSON.parse(key);
  if (!Array.isArray(slot) || slot.length !== 4) return false;
  const [id, startsAt, team, leg] = slot;
  return typeof id === "string" && id.length > 0 && Number.isSafeInteger(startsAt) && startsAt > 0 &&
    EXCHANGE_TEAMS.includes(team) && Number.isInteger(leg) && leg >= 1 && leg <= LIVE_CAPACITY / 2 &&
    noticeKey({ id, startsAt, team, leg }) === key;
}

// A duplicate may never receive seat data or mount a panel. Read only flags
// inherited from its opener, before relying on any slot-specific queries.
function shareInherited(publish: (key: string) => void) {
  try {
    const store = window.sessionStorage;
    const count = store.length;
    for (let i = 0; i < count; i++) try {
      const name = store.key(i);
      if (!name?.startsWith(noticePrefix)) continue;
      const key = name.slice(noticePrefix.length);
      if (!validNoticeKey(key) || store.getItem(name) !== "1") continue;
      publish(key);
      clearDismissalLater(key);
    } catch { /* skip an unreadable or malformed entry */ }
  } catch { /* session storage disabled */ }
}

export function storedDismissal(key: string) {
  for (const store of ["localStorage", "sessionStorage"] as const) try {
    if (window[store].getItem(noticePrefix + key) === "1") return true;
  } catch { /* try the other store */ }
  return false;
}

// An inherited sessionStorage entry has no cleanup timer in the new tab.
export function clearDismissalLater(key: string) {
  window.setTimeout(() => {
    for (const store of ["localStorage", "sessionStorage"] as const) try {
      window[store].removeItem(noticePrefix + key);
    } catch { /* storage disabled */ }
  }, RELAY_LEAD);
}

// A duplicate can mount after dismissal but before it knows its seat.
type Dismissals = {
  slots: Map<string, number>;
  pending?: { key: string; until: number };
  check: (key: string) => void;
  publish: (key: string) => void;
  changed?: (key: string) => void;
};
export const dismissals = new WeakMap<object, Dismissals>();

export function listenForDismissals(owner: object, requestActive = false) {
  let channel: BroadcastChannel;
  try { channel = new BroadcastChannel("relay-notice"); }
  catch { return; }
  const slots = new Map<string, number>();
  let mounted = true;
  const release = () => {
    if (!mounted && !slots.size) channel.close();
  };
  const send = (data: { key: string; dismissed?: true } | null) => {
    try { channel.postMessage(data); } catch { /* storage and page memory still work */ }
  };
  // Each tab expires its own copy. Replies never extend a live entry.
  const remember = (key: string) => {
    const now = performance.now();
    if ((slots.get(key) ?? 0) > now) return;
    const until = now + RELAY_LEAD;
    slots.set(key, until);
    window.setTimeout(() => {
      if (slots.get(key) === until) slots.delete(key);
      release();
    }, RELAY_LEAD);
  };
  // Fall back to a direct lookup if enumeration failed or storage changed.
  const restore = (key: string) => {
    if (!mounted || !storedDismissal(key)) return false;
    remember(key);
    clearDismissalLater(key);
    return true;
  };
  let checked: string | undefined;
  const state: Dismissals = {
    slots,
    check(key) {
      // This listener continues to receive dismissals while the seat moves.
      if (checked === key || (slots.get(key) ?? 0) > performance.now()) return;
      checked = key;
      if (restore(key)) {
        send({ key, dismissed: true });
        return;
      }
      state.pending = { key, until: performance.now() + 50 };
      window.setTimeout(() => {
        if (state.pending?.key === key) state.pending = undefined;
      }, 50);
      send({ key });
    },
    publish(key) {
      remember(key);
      send({ key, dismissed: true });
    },
  };
  channel.onmessage = ({ data }) => {
    const now = performance.now();
    if (data === null) {
      for (const [key, until] of slots) if (until > now) send({ key, dismissed: true });
      return;
    }
    if (typeof data?.key !== "string") return;
    if (data.dismissed === undefined) {
      const until = slots.get(data.key);
      if ((until ?? 0) > now || restore(data.key)) send({ key: data.key, dismissed: true });
    } else if (mounted && data.dismissed === true) {
      remember(data.key);
      state.changed?.(data.key);
    }
  };
  dismissals.set(owner, state);
  if (requestActive) {
    send(null);
    shareInherited(state.publish);
  }
  return () => {
    mounted = false;
    dismissals.delete(owner);
    release();
  };
}
