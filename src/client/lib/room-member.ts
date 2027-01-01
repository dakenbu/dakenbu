function getMemberStorageKey(slug: string) {
  return `dakenbu_member_${slug}`;
}

interface MemberName {
  nickname: string;
  nicknameRevision?: number;
}

export interface StoredMember extends MemberName {
  anonymousToken: string;
}

function readRevision(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function decode(raw: string | null): StoredMember | undefined {
  try {
    const saved = raw && JSON.parse(raw);
    if (typeof saved?.anonymousToken === "string" && typeof saved?.nickname === "string") {
      return { anonymousToken: saved.anonymousToken, nickname: saved.nickname, nicknameRevision: readRevision(saved.nicknameRevision) };
    }
  } catch { /* Disregard malformed entries. */ }
}

function readMemberRecord(slug: string): { raw?: string | null; member?: StoredMember } {
  try {
    const raw = localStorage.getItem(getMemberStorageKey(slug));
    return { raw, member: decode(raw) };
  } catch { return {}; }
}

export function readStoredMember(slug: string) {
  return readMemberRecord(slug).member;
}

function changeId() {
  return crypto.randomUUID?.() ?? Date.now() + "-" + Math.random();
}

// The version belongs to this token's nickname only. The random change ID
// also distinguishes two admissions when the name and token stay the same.
function writeMember(slug: string, member: StoredMember) {
  try {
    const { anonymousToken, nickname, nicknameRevision } = member;
    const raw = JSON.stringify({ anonymousToken, nickname, nicknameRevision, change: changeId() });
    window.localStorage.setItem(getMemberStorageKey(slug), raw);
    return raw;
  } catch { return undefined; }
}

export function storeMember(slug: string, member: StoredMember) {
  return writeMember(slug, member) !== undefined;
}

function newerName(candidate: MemberName, current: MemberName) {
  return (candidate.nicknameRevision ?? -1) > (current.nicknameRevision ?? -1);
}

function observeMember(slug: string, signal: AbortSignal, changed: (raw: string | null, old: string | null) => void) {
  const key = getMemberStorageKey(slug);
  window.addEventListener("storage", event => {
    if (event.key !== key && event.key !== null) return;
    try { if (event.storageArea && event.storageArea !== localStorage) return; } catch { /* use event values */ }
    // The stored value may already be A again when the A → B event arrives.
    changed(event.newValue, event.oldValue);
  }, { signal });
}

// Rejoining on this page must not reapply an earlier 401 if storage
// was temporarily unreadable. Snapshot known markers per request so a
// concurrent admission cannot hide a new expiry from an older one.
const knownExpiries = new Map<string, Set<string>>();

// Start before the join POST: the ID is only known when its response
// arrives. Keep listening through admission, even while the tab is hidden.
function watchExpiry(slug: string, signal: AbortSignal) {
  const key = "dakenbu_member_expired:" + slug;
  function read() {
    try { return localStorage.getItem(key); } catch { return undefined; }
  }
  const known = knownExpiries.get(slug) ?? new Set<string>();
  knownExpiries.set(slug, known);
  const stored = read();
  if (stored) known.add(stored);
  const before = new Set(known);
  const invalid = new Set<string>();
  let onChange: ((id: string) => void) | undefined;
  function accept(raw: unknown) {
    if (typeof raw !== "string" || before.has(raw)) return;
    let id: unknown;
    try { id = JSON.parse(raw)?.id; } catch { return; }
    if (typeof id !== "string") return;
    known.add(raw);
    if (!invalid.has(id)) {
      invalid.add(id);
      onChange?.(id);
    }
  }
  window.addEventListener("storage", event => {
    if (event.key !== key) return;
    try { if (event.storageArea && event.storageArea !== localStorage) return; } catch { /* use the event */ }
    accept(event.newValue);
  }, { signal });
  let peers: BroadcastChannel | undefined;
  try {
    peers = new BroadcastChannel("dakenbu-member:" + slug);
    peers.onmessage = event => accept(event.data);
    signal.addEventListener("abort", () => peers?.close(), { once: true });
  } catch { /* The storage event and synchronous checks still work. */ }
  return {
    listen(change: (id: string) => void) { onChange = change; },
    expired(id: string) { accept(read()); return invalid.has(id); },
    send(id: string) {
      // Neither channel carries a name, credential or score.
      const marker = JSON.stringify({ id, change: changeId() });
      known.add(marker);
      try { localStorage.setItem(key, marker); } catch { /* Try the channel too. */ }
      try { peers?.postMessage(marker); } catch { /* The sending tab still leaves. */ }
    },
  };
}

// A room keeps this lifetime across its views and explicit name changes.
export interface Admission {
  token: string;
  nickname: string;
  savedRaw?: string;
  nicknameRevision?: number;
  pendingName: boolean;
  remembered: boolean;
  expiry: ReturnType<typeof watchExpiry>;
  end: AbortController;
  matches(raw: string | null): boolean;
  markStored(): void;
}

export type ActiveAdmission = Admission & { memberId: string; watch: ReturnType<typeof watchStoredMember> };

export function beginMemberJoin(slug: string, previous?: ActiveAdmission) {
  const end = new AbortController();
  const expiry = watchExpiry(slug, end.signal);
  let admitted = false;
  let before = readMemberRecord(slug);
  if (before.raw === undefined) before = readMemberRecord(slug);
  const baseline = before.raw === undefined ? previous?.watch.lastSaved() : before.raw;
  const events = new AbortController();
  let observed: (StoredMember & { raw: string }) | false | undefined;

  observeMember(slug, events.signal, (raw, old) => {
    const next = decode(raw);
    if (!next || raw === null || observed === false || (observed && observed.anonymousToken !== next.anonymousToken)) {
      observed = false;
      return;
    }
    // A versioned change can supersede a missed event, including when
    // storage cannot be read. Old clients only identify the previous value.
    const prior = observed?.raw ?? baseline;
    if (next.nicknameRevision === undefined && old && prior && old !== prior) return;
    if (observed && newerName(observed, next)) return;
    observed = { ...next, raw };
  });
  function cancel() {
    events.abort();
    if (!admitted) end.abort();
  }
  function confirm(id: string, member: StoredMember): Admission | undefined {
    if (typeof id !== "string" || !id.trim() || events.signal.aborted || expiry.expired(id)) return;
    events.abort();
    let now = readMemberRecord(slug);
    if (now.raw === undefined) now = readMemberRecord(slug);
    // Recheck the exact value we are about to replace. A missed read on
    // submit is not evidence that an empty slot has always been empty.
    if (!accepts(now)) return;
    const token = member.anonymousToken;
    // Another tab can receive the same replacement token first. Any
    // intervening third participant or deletion invalidates this request.
    if (observed === false || (observed && observed.anonymousToken !== token)) return;
    const same = now.member?.anonymousToken === token;
    const unchanged = before.raw === now.raw || (before.raw === undefined && (!!previous || now.raw === null));
    if (now.raw !== undefined && !same && (observed !== undefined || !unchanged)) return;
    // D1 changes the name and its revision in one statement. A tab can
    // observe a newer revision during this request, even if its own last
    // write failed. Compare only names of the confirmed participant.
    const prior = decode(baseline ?? null)?.anonymousToken === token ? baseline ?? undefined : undefined;
    let savedRaw = now.raw === undefined ? observed?.raw ?? prior : same ? now.raw ?? undefined : undefined;
    let name: MemberName = { nickname: member.nickname, nicknameRevision: readRevision(member.nicknameRevision) };
    const active = previous?.token === token ? previous.watch.name() : undefined;
    if (active && newerName(active, name)) name = active;
    if (observed && newerName(observed, name)) name = observed;
    if (same && now.member && now.raw !== prior && newerName(now.member, name)) name = now.member;

    // Never write over an unreadable participant. Write the selected name,
    // including its revision, even when this is an ordinary re-entry.
    const written = now.raw === undefined ? undefined : writeMember(slug, {
      anonymousToken: token, nickname: name.nickname, nicknameRevision: name.nicknameRevision,
    });
    if (written) savedRaw = written;
    const remembered = savedRaw !== undefined;
    let fallback = remembered ? undefined : now.raw ?? before.raw ?? null;
    admitted = true;
    return {
      token, nickname: name.nickname, nicknameRevision: name.nicknameRevision,
      savedRaw, pendingName: !written, remembered, end, expiry,
      markStored() { fallback = undefined; },
      matches(raw) {
        if (decode(raw)?.anonymousToken !== token) return fallback === raw;
        fallback = undefined;
        return true;
      },
    };
  }
  function accepts({ raw } = before) {
    return !previous || (!previous.end.signal.aborted && !previous.expiry.expired(previous.memberId) &&
      (raw === undefined || previous.matches(raw)));
  }
  return { saved: before.member, unreadable: before.raw !== null && !before.member, accepts, cancel, confirm };
}

// Serialize explicit renames of one member across tabs. A name alone
// cannot distinguish A → B → A while an older request is still in flight.
// There is no lock on practice itself, automatic restores or other members.
export async function withMemberRename(id: string, signal: AbortSignal, submit: () => Promise<void>) {
  let invoked = false;
  try {
    if (navigator.locks?.request) {
      return await navigator.locks.request("dakenbu-member-rename:" + id, { signal }, async () => {
        invoked = true;
        await submit();
      });
    }
  } catch (error) {
    // A denied lock API can fall back to the server's name comparison.
    // Never retry a submitted join, even if its response was lost.
    if (invoked || signal.aborted) throw error;
  }
  if (!signal.aborted) await submit();
}

export function watchStoredMember(
  slug: string, id: string, admission: Admission, leave: () => void,
  renamed: (name: string) => void, restored: () => void,
) {
  const { signal } = admission.end;
  let { nickname, nicknameRevision, savedRaw, remembered, pendingName } = admission;
  function acceptName(confirmed: Admission) {
    nickname = confirmed.nickname;
    nicknameRevision = confirmed.nicknameRevision;
    pendingName = confirmed.pendingName;
    // A failed read during rename does not invalidate the previous disk
    // baseline. It lets us distinguish our own unsaved name from a new one.
    savedRaw = confirmed.savedRaw ?? savedRaw;
    if (confirmed.remembered) {
      admission.markStored();
      remembered = true;
    }
  }
  const replaced = () => {
    if (signal.aborted) return;
    admission.end.abort();
    leave();
  };

  admission.expiry.listen(changed => { if (changed === id) replaced(); });
  function verify(notification?: string | null, retry = false, old?: string | null) {
    if (signal.aborted) return false;
    const record = readMemberRecord(slug);
    const { raw } = record;
    // A saved participant that can't be read isn't evidence of a switch,
    // and cannot authorize a score from a previous visit. A removal (null)
    // or a different participant still ends the admission as usual.
    const expired = admission.expiry.expired(id);
    if (remembered && raw !== null && !record.member && !expired && notification === undefined) return;
    if (expired || (raw !== undefined && !admission.matches(raw))) {
      replaced();
      return false;
    }
    const latest = raw === undefined ? notification : raw;
    const member = raw === undefined ? decode(notification ?? null) : record.member;
    if (member?.anonymousToken === admission.token && latest != null) {
      if (!remembered) {
        remembered = true;
        restored();
      }
      if (latest !== savedRaw) {
        if (raw === undefined && member.nicknameRevision === undefined && old && savedRaw && old !== savedRaw) return true;
        savedRaw = latest;
        if (newerName({ nickname, nicknameRevision }, member)) {
          // A late write must not roll back a locally confirmed rename.
          pendingName = true;
        } else if (newerName(member, { nickname, nicknameRevision }) || nicknameRevision === undefined) {
          nicknameRevision = member.nicknameRevision;
          pendingName = false;
          if (nickname !== member.nickname) {
            nickname = member.nickname;
            renamed(nickname);
          }
        } else {
          pendingName = nickname !== member.nickname;
        }
      }
      if (retry && raw !== undefined && pendingName) {
        const written = writeMember(slug, { ...member, nickname, nicknameRevision });
        if (written) {
          savedRaw = written;
          pendingName = false;
        }
      }
    } else if (retry && !remembered && raw === null) {
      // Retry only into an unchanged, empty slot.
      savedRaw = writeMember(slug, { anonymousToken: admission.token, nickname, nicknameRevision });
      if (savedRaw) {
        pendingName = false;
        admission.markStored();
        remembered = true;
        restored();
      }
    }
    return true;
  }
  const check = () => verify() !== false;
  const checkRetry = () => verify();
  const recover = () => verify(undefined, true);
  observeMember(slug, signal, (raw, old) => {
    const next = decode(raw);
    if (raw !== null && !next) {
      verify();
      return;
    }
    if (next?.anonymousToken !== admission.token) replaced();
    else {
      admission.matches(raw);
      verify(raw, false, old);
    }
  });
  if (!remembered) queueMicrotask(recover);
  window.addEventListener("focus", recover, { signal });
  window.addEventListener("pageshow", recover, { signal });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) recover(); }, { signal });
  function expire() {
    if (!check()) return;
    admission.expiry.send(id);
    replaced();
  }
  return {
    check, checkRetry, expire, acceptName, currentNickname: () => nickname,
    lastSaved: () => savedRaw, remembered: () => remembered,
    name: () => ({ nickname, nicknameRevision }),
  };
}
