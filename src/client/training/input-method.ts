export type InputMethod = "roman" | "kana";
export type MethodChoice = {
  method: InputMethod;
  notice?: string;
  unsaved?: true;
  staleTab?: { method?: InputMethod; revision?: number; candidate?: number; failedAt: number; clock: number };
};

const personalKey = "dakenbu_training_method_v1";
const revisionKey = "dakenbu_personal_method_revision_v1";
const lastSeen = new WeakMap<Window, number>();

type Revision = { id: number; clock: number; fallback?: InputMethod; replaces?: InputMethod };

// Use the shared monotonic time origin only to check the order of
// selections when a tab's original revision could not be read.
const clock = () => performance.timeOrigin + performance.now();
const sequenceSize = 1000;
const invalidRevision = -1;

function readRevision(raw: string | null): Revision {
  if (raw === null) return { id: 0, clock: 0 };
  try {
    const { id, clock, fallback, replaces } = JSON.parse(raw);
    if (Number.isSafeInteger(id) && id > 0 && Number.isFinite(clock) && clock > 0 &&
        (fallback === undefined || known(fallback)) &&
        (replaces === undefined || (known(replaces) && fallback && replaces !== fallback))) {
      return { id, clock, fallback, replaces };
    }
  } catch { /* damaged marker */ }
  return { id: invalidRevision, clock: 0 };
}

function tabRevision() {
  try {
    const revision = readRevision(window.sessionStorage.getItem(revisionKey));
    lastSeen.set(window, revision.id);
    return revision;
  } catch { return undefined; }
}

function knownRevision() {
  return tabRevision()?.id ?? (typeof window !== "undefined" ? lastSeen.get(window) : undefined);
}

// One marker in this tab only. A failed write can leave either a missing
// key or the old method. Remember which value the explicit choice replaced.
// After a successful primary write, replace or remove the old marker.
function markSelection(fallback?: InputMethod, replaces?: InputMethod) {
  const previous = knownRevision() ?? 0;
  try {
    const id = Date.now() * sequenceSize + (previous % sequenceSize + 1) % sequenceSize;
    window.sessionStorage.setItem(revisionKey, JSON.stringify({ id, clock: clock(), fallback, replaces }));
    lastSeen.set(window, id);
    return id;
  } catch { /* invalidate an earlier marker or fallback below */ }
  try {
    window.sessionStorage.removeItem(revisionKey);
    lastSeen.set(window, 0);
    return 0;
  } catch { /* no evidence of a re-selection may remain */ }
}

const mayNeedToChoose = "再読み込みすると、入力方式を選び直す必要があるかもしれません";
const tabOnly = "このタブでのみ入力方式を覚えました";
const historyWarning = "履歴から戻ると、前の入力方式が表示されることがあります";

// Only an explicit personal visit uses the shared preference. A room may
// supply a confirmed participant ID, never a name or a credential.
type Owner = "personal" | { id: string };

function keyFor(owner: Owner) {
  if (owner === "personal") return personalKey;
  return owner.id?.trim() ? personalKey + ":" + owner.id : undefined;
}

function known(value: string | null) {
  return value === "kana" || value === "roman" ? value : undefined;
}

// Called on entry, outside render. A page returning from the history cache
// can also supply its previous choice. Reading storage itself can throw.
export function openMethod(owner: Owner, current?: MethodChoice): MethodChoice {
  const key = keyFor(owner);
  if (!key) return { method: "roman" };
  // A document restored from history cannot vouch for changes made
  // while another document owned its tab. Cache reads for this visit only.
  if (owner === "personal" && typeof window !== "undefined") lastSeen.delete(window);
  let failed = false;
  let conflict = false;
  let stored: InputMethod | undefined;
  try { stored = known(window.sessionStorage.getItem(key)); } catch { failed = true; }
  if (owner === "personal") {
    const marker = tabRevision();
    // An unreadable fallback may be the only copy of this tab's
    // preference. Never pin another tab's default over it.
    if (!marker) {
      if (current && (!stored || current.staleTab || current.unsaved)) {
        return { ...current, notice: current.notice ?? mayNeedToChoose };
      }
      failed = true;
    }
    const primary = stored;
    if (marker?.fallback && (!stored || marker.replaces === stored)) {
      // If the primary and marker became unwritable in turn, either one
      // could be newer. Keep the fallback visible and invite a new choice.
      conflict = !!stored;
      stored = marker.fallback;
    }
    const stale = current?.staleTab;
    if (stale && (!primary || !stale.method || stale.method === stored || stale.method === primary)) {
      // Unreadable is not the same as missing (0). When we never saw
      // the old revision, only a later selection can supersede this one.
      if (!marker || marker.id === stale.revision) return current;
      const revision = marker.id;
      if (revision === invalidRevision) return { ...current, staleTab: { ...stale, revision } };
      // A changed marker is enough when we saw the old one. Otherwise
      // a wall clock correction can make a pre-existing marker look new.
      if (stale.revision === undefined && (stale.candidate === undefined || stale.candidate === revision)) {
        const time = Math.floor(revision / sequenceSize);
        if (time > Date.now()) return { ...current, staleTab: { ...stale, candidate: revision } };
        const earlier = time < stale.failedAt;
        if (earlier && marker.clock <= stale.clock) return { ...current, staleTab: { ...stale, revision } };
        // When the clocks disagree, leave the order unresolved. An explicit
        // selection or a changed marker can settle it on a later visit.
        if (earlier || marker.clock <= stale.clock) {
          const notice = stored && stored !== current.method
            ? "保存した入力方式と画面の選択が違います。使う方式を選び直してください。" : mayNeedToChoose;
          return { ...current, notice, staleTab: { ...stale, candidate: revision } };
        }
      }
    }
  }
  if (stored && conflict) return { method: stored, notice: "入力方式の保存内容が一致しません。使う方式を選び直してください。" };
  if (stored) return failed ? { method: stored, notice: mayNeedToChoose } : { method: stored };

  let method: InputMethod = "roman";
  if (owner === "personal") {
    // During a history restore, an unreadable tab may still hold a choice.
    // A different tab's default must not replace it or clear staleTab.
    // Also keep an explicit choice if both writes had failed.
    if (failed && current) return { ...current, notice: mayNeedToChoose };
    if (current?.unsaved) return current;
    method = current?.method ?? "roman";
    try {
      method = known(window.localStorage.getItem(key)) ?? (failed ? method : "roman");
      // Pin even the initial default to this tab. A failed read must never
      // replace a choice that may still be present in either store.
      if (!failed) window.sessionStorage.setItem(key, method);
    } catch { failed = true; }
  }
  return failed ? { method, notice: mayNeedToChoose } : { method };
}

// Explicit choices (including a re-selection) are the only writes that
// change the browser default. Progress and its locks are independent.
export function selectMethod(owner: Owner, method: InputMethod): MethodChoice {
  const key = keyFor(owner);
  if (!key) return { method };
  const choice: MethodChoice = { method };
  let savedTab = false;
  let removed = false;
  try {
    window.sessionStorage.setItem(key, method);
    savedTab = true;
    if (owner === "personal" && !markSelection()) {
      choice.notice = historyWarning;
      const old = tabRevision();
      if (old?.replaces === method) {
        choice.notice = mayNeedToChoose + "。" + historyWarning;
        choice.staleTab = { method, revision: old.id, failedAt: Date.now(), clock: clock() };
      }
    }
  } catch {
    choice.notice = mayNeedToChoose;
    // Preserve this selection on history restore, even if we can remove
    // the old value. A different tab can change the browser default and
    // another page may copy that default without a new explicit choice.
    if (owner === "personal") choice.staleTab = { revision: knownRevision(), failedAt: Date.now(), clock: clock() };
    try { window.sessionStorage.removeItem(key); removed = true; } catch {
      if (choice.staleTab) {
        try { choice.staleTab.method = known(window.sessionStorage.getItem(key)); } catch { /* unreadable */ }
      }
    }
  }
  if (owner === "personal") {
    const stale = choice.staleTab;
    let backup: number | undefined;
    if (!savedTab && stale) {
      const other = method === "kana" ? "roman" : "kana";
      backup = markSelection(method, removed || stale.method === method ? undefined : other);
      if (backup !== undefined) stale.revision = backup;
      if (!backup) choice.notice = mayNeedToChoose + "。" + historyWarning;
    }
    try {
      window.localStorage.setItem(key, method);
    } catch {
      if (savedTab) choice.notice = choice.notice ? tabOnly + "。" + choice.notice : tabOnly;
      else if (!backup) choice.unsaved = true;
    }
  }
  return choice;
}
