import { randomRequestId } from "../lib/request-id";
import { ogura, type OguraPoem } from "../../shared/ogura";
import { getJstDayKey } from "../../shared/scoring";
import { authorReadings, memoryMode, modes, type Mode, type Round } from "./classics";

export const progressKey = "dakenbu:ogura";
const edition = ogura.map(item => item.revision).join(".");
// Every revised poem advances the catalog. Keep the original format for
// edition one so an older tab will also reject later generations as unknown.
const generation = ogura.reduce((n, item) => n + item.revision - 1, 1);
const catalog = generation === 1 ? { edition } : { edition, generation };
export const statuses = {
  fresh: "未挑戦", practicing: "練習中", helped: "手本使用で完走", solo: "ヒントなしで正解",
};
type Entry = { day: string; status: Exclude<keyof typeof statuses, "fresh">; usedModel: boolean; answerId?: string };
export interface Progress {
  version: 1;
  entries: Record<string, Entry>;
  edition: string;
  generation?: number;
  priorEdition?: string; // A revised poem may not have been attempted yet.
  completed: number;
  inherited?: number; // Retained completions from earlier editions or a finished run.
  lap?: string | number; // One local run ID. Prior versions used a counter after the first run.
  recordId?: string; // Local to this saved set of exercises, until it is deleted.
}

export function emptyProgress(): Progress {
  return { version: 1, entries: {}, ...catalog, completed: 0 };
}

export function todayPoem(now = new Date()) {
  const days = Date.parse(getJstDayKey(now)) / 86400000;
  return ogura[((days % ogura.length) + ogura.length) % ogura.length];
}

function key(item: OguraPoem, mode: Mode) {
  return `${mode}:${item.id}:${item.revision}`;
}

export function entry(progress: Progress, item: OguraPoem, mode: Mode): Entry | undefined {
  return progress.entries[key(item, mode)];
}

// Call only on start, reveal or successful confirmation. A retry keeps the last result until reveal or completion.
export function record(progress: Progress, round: Round, now = new Date()): Progress {
  const { item, mode, usedModel } = round;
  if (round.status === "wrong" && !usedModel) return progress;
  const done = round.status === "done";
  const revealed = memoryMode(mode) && usedModel;
  const last = entry(progress, item, mode);
  const day = getJstDayKey(now);
  if (!done && !revealed && last) {
    // Resuming unfinished practice changes only its date. A mere retry
    // leaves a previously revealed answer or completion untouched.
    if (last.day >= day || last.status !== "practicing" || (memoryMode(mode) && last.usedModel)) return progress;
    return { ...progress, entries: { ...progress.entries, [key(item, mode)]: { ...last, day } } };
  }
  if (mode === "hundred" && item.number !== progress.completed + 1) {
    // Another tab already completed this poem. A separate attempt may finish
    // on a later JST day, but cannot change the position or the result.
    if (!done || item.number > progress.completed || last?.status !== "helped" || day <= last.day
      || item.revision !== ogura[item.number - 1].revision) return progress;
    return { ...progress, entries: { ...progress.entries, [key(item, mode)]: { ...last, day } } };
  }
  const result: Entry = {
    day, usedModel, status: done ? usedModel ? "helped" : "solo" : "practicing",
  };
  const completed = mode === "hundred" && done ? item.number : progress.completed;
  if (last?.day === result.day && last.status === result.status && last.usedModel === usedModel
    && completed === progress.completed) return progress;
  return {
    ...progress, entries: { ...progress.entries, [key(item, mode)]: result },
    completed,
  };
}

// Keep one version per actual reveal or confirmation. Reprocessing the
// same action is idempotent; a new attempt can have the same day and result.
const answers = new WeakMap<Round, string>();
function recordAttempt(progress: Progress, round: Round) {
  const next = record(progress, round);
  if (!memoryMode(round.mode) || (!round.usedModel && round.status !== "done")) return next;
  const id = key(round.item, round.mode);
  const result = next.entries[id];
  if (result.answerId && result.answerId === answers.get(round)) return next;
  const answerId = randomRequestId();
  answers.set(round, answerId);
  return { ...next, entries: { ...next.entries, [id]: { ...result, answerId } } };
}

export interface Filters {
  number?: string;
  author?: string;
  upper?: string;
  status?: keyof typeof statuses;
  weak?: boolean;
}

export function selectPoems(progress: Progress, mode: Mode, filters: Filters): OguraPoem[] {
  const { number, author, upper, status, weak } = filters;
  return ogura.filter(item => {
    if (number && String(item.number) !== number) return false;
    const last = entry(progress, item, mode);
    if (status && (last?.status ?? "fresh") !== status) return false;
    if (weak && !last?.usedModel) return false;
    if (author && ![item.author, ...authorReadings(item)].some(name => name.includes(author))) return false;
    const parts = item.segments.slice(0, 3);
    return !upper || parts.map(p => p.text).join("").includes(upper)
      || parts.map(p => p.reading).join("").includes(upper);
  });
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function revisionNumber(value: string) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

function validEntry(id: string, value: unknown) {
  const [mode, poem, revision, ...rest] = id.split(":");
  if (rest.length || !Object.hasOwn(modes, mode) || !ogura.some(item => item.id === poem)
    || !revisionNumber(revision) || !object(value)) return false;
  const { day, status, usedModel, answerId } = value;
  const hasAnswer = Object.hasOwn(value, "answerId");
  if (Object.keys(value).length !== 3 + Number(hasAnswer)) return false;
  if (hasAnswer && (!memoryMode(mode as Mode) || (status === "practicing" && !usedModel)
    || typeof answerId !== "string" || !/^[0-9a-f]{32}$/.test(answerId))) return false;
  if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))
    || new Date(day).toISOString().slice(0, 10) !== day || typeof usedModel !== "boolean") return false;
  if (!memoryMode(mode as Mode) && !usedModel) return false;
  return status === "practicing" || status === (usedModel ? "helped" : "solo");
}

function valid(value: unknown): value is Progress {
  if (!object(value)) return false;
  const hasLap = Object.hasOwn(value, "lap");
  const legacyLap = typeof value.lap === "number" && Number.isSafeInteger(value.lap) && value.lap >= 2;
  if (hasLap && !legacyLap && (typeof value.lap !== "string" ||
    !/^[0-9a-f]{32}$/.test(value.lap) &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.lap))) return false;
  const hasHistory = Object.hasOwn(value, "inherited");
  const inherited = hasHistory ? value.inherited : 0;
  if (typeof inherited !== "number" || !Number.isInteger(inherited) || inherited < 0 || inherited > ogura.length) return false;
  const hasGeneration = Object.hasOwn(value, "generation");
  const hasPriorEdition = Object.hasOwn(value, "priorEdition");
  let priorRevisions = typeof value.priorEdition === "string" ? value.priorEdition.split(".") : undefined;
  if (hasPriorEdition && (!hasHistory || value.priorEdition === value.edition || priorRevisions?.length !== ogura.length
    || !priorRevisions.every(revisionNumber))) return false;
  const hasRecord = Object.hasOwn(value, "recordId");
  if (hasRecord && (typeof value.recordId !== "string" || !/^[0-9a-f]{32}$/.test(value.recordId))) return false;
  const fields = 4 + Number(hasLap) + Number(hasHistory) + Number(hasGeneration) + Number(hasPriorEdition) + Number(hasRecord);
  if (Object.keys(value).length !== fields || value.version !== 1
    || !object(value.entries) || typeof value.edition !== "string"
    || typeof value.completed !== "number" || !Number.isInteger(value.completed)
    || value.completed < 0 || value.completed > ogura.length) return false;
  const revisions = value.edition.split(".");
  if (revisions.length !== ogura.length || !revisions.every(revisionNumber)) return false;
  // A legacy snapshot can be read by an older edition, but no pair
  // of editions can be newer in one poem and older in another.
  if (priorRevisions) {
    const changes = priorRevisions.map((prior, i) => Number(revisions[i]) - Number(prior));
    if (changes.some(change => change > 0) && changes.some(change => change < 0)) return false;
  }
  if (hasRecord && !hasGeneration && revisions.some(revision => revision !== "1")) return false;
  const saved = revisions.reduce((n, revision) => n + Number(revision) - 1, 1);
  if (hasGeneration && (value.generation !== saved || saved < 2 || saved > generation ||
    revisions.some((revision, i) => Number(revision) > ogura[i].revision))) return false;
  // In older records the first revision has exactly one possible predecessor.
  if (!hasPriorEdition && hasHistory && saved === 2) priorRevisions = revisions.map(() => "1");
  // Starting poem N requires a completion for each earlier poem. A new lap
  // retains the whole previous lap, and a new edition retains past revisions.
  const finished = new Set<string>();
  const retained = new Set<string>();
  let priorCompletion = false;
  let firstStarted = false;
  let currentFinished = 0;
  let revisedBeyondPosition = false;
  const required = legacyLap ? ogura.length : Math.max(value.completed, inherited);
  for (const [id, result] of Object.entries(value.entries)) {
    if (!validEntry(id, result)) return false;
    const [mode, poem, revision] = id.split(":");
    const index = ogura.findIndex(item => item.id === poem);
    const prior = revision !== revisions[index];
    if (prior && (!hasHistory || Number(revision) > Math.max(Number(revisions[index]), Number(priorRevisions?.[index] ?? 0)))) return false;
    if (mode !== "hundred") continue;
    if (index === 0) firstStarted = true;
    const limit = prior ? inherited : required;
    const done = object(result) && result.status === "helped";
    if (index > limit || (done && index === limit)) return false;
    if (done) finished.add(poem);
    if (prior && done) priorCompletion = true;
    if (!prior && done) currentFinished++;
    if (priorRevisions && index < inherited && done && (prior || priorRevisions[index] === revision)) retained.add(poem);
    if (!prior && priorRevisions && priorRevisions[index] !== revision
      && (index > value.completed || (index === value.completed && done))) revisedBeyondPosition = true;
  }
  if (hasLap && !firstStarted) return false;
  if (hasRecord && (!Object.keys(value.entries).length || (firstStarted && !hasLap))) return false;
  // A run ID alone does not imply a previous run. Only a full set of
  // completions can come from another run of the same edition.
  const finishedRun = hasLap && inherited === ogura.length && currentFinished === ogura.length;
  if (priorRevisions && !finishedRun && (revisedBeyondPosition || retained.size !== inherited)) return false;
  if (inherited > value.completed && !finishedRun && !hasPriorEdition && !priorCompletion
    && revisions.every(r => r === "1")) return false;
  if (finished.size !== required) return false;
  for (let i = 0; i < required; i++) if (!finished.has(ogura[i].id)) return false;
  // Without a full lap before the revision, a later lap must have completed
  // every poem in the current edition at least once.
  const current = legacyLap && inherited < ogura.length ? ogura.length : value.completed;
  for (let i = 0; i < current; i++) {
    const result = value.entries[`hundred:${ogura[i].id}:${revisions[i]}`];
    if (!object(result) || result.status !== "helped") return false;
  }
  return true;
}

export interface Session {
  progress: Progress;
  // During corruption only the screen advances. Keep at most one pending
  // state from before it, so recovery never merges the displayed answers.
  screenOnly?: true;
  beforeCorruption?: Pick<Session, "progress" | "pausedAt" | "held" | "pendingAfterReload">;
  // null means there was no record. While storage is unavailable keep the last
  // known value separately so a later update in another tab can still be read.
  previous?: string | null;
  pausedAt?: string | null;
  // A successful manual read can still leave earlier answers waiting to be written.
  pendingAfterReload?: true;
  // A clear notification names no record. If storage is unreadable, keep
  // the old answers separately until we know which record still exists.
  held?: { progress: Progress; baseline: string };
}

// An older edition's entry still identifies a started run. In particular,
// revising poem 1 does not turn its legacy record into a blank one.
function hasRun(progress: Progress) {
  return Object.keys(progress.entries).some(id => id.startsWith("hundred:"));
}

// These markers are local to the current screen. "new" means we still
// need a run ID on the first successful write; older runs keep their ID.
function runId(session: Session): string | number | null {
  if (session.progress.lap !== undefined) return session.progress.lap;
  const raw = session.previous === undefined ? session.pausedAt : session.previous;
  if (raw === undefined) return null;
  if (raw === null) return "new";
  const saved: Progress = JSON.parse(raw);
  return hasRun(saved) ? "legacy" : "new";
}

// An answer opened before the first successful start may join that run.
// A manual new start retains all 100 completions (a counter in older data).
function firstRun(progress: Progress, pausedAt?: string | null) {
  // Unsaved history recovered into a stored run is not a new run.
  // An explicit local restart always has a different ID.
  if (pausedAt) {
    const saved: Progress = JSON.parse(pausedAt);
    if (saved.lap === progress.lap) progress = saved;
  }
  return typeof progress.lap !== "number" && progress.inherited !== ogura.length;
}

function savedSet(session: Session) {
  if (session.progress.recordId) return session.progress.recordId;
  return typeof (session.previous ?? session.pausedAt) === "string" ? "legacy" : undefined;
}

export function openedProgress(session: Session) {
  if (session.screenOnly) return { lap: null, recordId: undefined, screenOnly: true };
  // Before the first successful read or write of a record, the answer
  // belongs to the first saved set we can identify.
  const recordId = savedSet(session);
  return { lap: recordId ? runId(session) : null, recordId };
}

export function loadProgress(): Session {
  return readForPractice() ?? { progress: emptyProgress() };
}

function screenOnly(session?: Session): Session {
  if (session?.screenOnly) return session;
  return {
    progress: session?.progress ?? emptyProgress(), screenOnly: true,
    ...(session && session.previous === undefined && { beforeCorruption: session }),
  };
}

function readForPractice(session?: Session) {
  const current = readProgress(session);
  return current === null ? screenOnly(session) : current;
}

function pause(session: Session, progress = session.progress): Session {
  if (session.previous === undefined && progress === session.progress) return session;
  return { progress, pausedAt: session.previous === undefined ? session.pausedAt : session.previous, held: session.held };
}

// Keep the reference for identifying notifications only. Always request
// current storage access before reading or writing any value.
let progressArea: Storage | undefined;
function readStored() {
  try {
    progressArea = localStorage;
    return progressArea.getItem(progressKey);
  } catch { return undefined; }
}

function progressChanged(event: StorageEvent) {
  if (event.key !== null && event.key !== progressKey) return false;
  try { progressArea = localStorage; } catch { /* Use the previously observed area. */ }
  return event.storageArea === progressArea;
}

export function progressDeleted(event: StorageEvent) {
  return event instanceof StorageEvent && event.newValue === null && progressChanged(event);
}

export function refreshProgress(session: Session, event?: StorageEvent): Session {
  if (event && event instanceof StorageEvent) {
    if (!progressChanged(event)) return session;
    // Old records have no unique ID. For newer ones, re-read and compare
    // IDs below: the deletion may predate the current unsaved completion.
    const recordId = savedSet(session.beforeCorruption ?? session);
    if (event.newValue === null && recordId) {
      if (recordId === "legacy") return loadProgress();
      const current = readForPractice(session);
      if (current) return current;
      if (session.screenOnly) return session;
      if (event.oldValue !== null) {
        try {
          if (JSON.parse(event.oldValue)?.recordId !== session.progress.recordId) return pause(session);
        } catch { /* Verify against the next readable value. */ }
      }
      // New questions start unbound. Held answers never enter another set.
      const baseline = session.previous ?? session.pausedAt;
      return baseline ? { progress: emptyProgress(), held: { progress: session.progress, baseline } }
        : { progress: emptyProgress() };
    }
  }
  return readForPractice(session) ?? pause(session);
}

function sameEntry(a: Entry, b?: Entry) {
  return a.status === b?.status && a.day === b.day && a.usedModel === b.usedModel && a.answerId === b.answerId;
}

function answered(id: string, result: Entry) {
  return result.status !== "practicing" || (result.usedModel && memoryMode(id.split(":")[0] as Mode));
}

// On first contact adopt the stored run. After that, compare with the last
// observed record and reconcile the numbered run in recoverCompletions.
function recoverAttempts(saved: Progress, pending: Progress, before?: Progress): Progress {
  // An explicit restart before the first read leaves 100 answers in memory.
  // Keep them as history, even if the stored run has its own position, and
  // carry that history across further refreshes until the first write.
  const keepHistory = pending.inherited === ogura.length && (!before || saved.inherited !== ogura.length);
  // Keep the saved run's identity, even when it has no ID yet. Assigning
  // the provisional ID now would turn a later refresh into a restart.
  if (keepHistory) saved = { ...saved, inherited: ogura.length };
  const sameLap = !before && (pending.lap === undefined || saved.lap === pending.lap
    || !hasRun(saved));
  const completed = sameLap ? Math.max(saved.completed, pending.completed) : saved.completed;
  const entries = { ...saved.entries };
  let changed = completed !== saved.completed;
  for (const [id, attempt] of Object.entries(pending.entries)) {
    const previous = entries[id];
    if (sameEntry(attempt, previous) || (before && sameEntry(attempt, before.entries[id]))) continue;
    if (!sameLap && !keepHistory && id.startsWith("hundred:")) {
      // Completion counts can be equal while a practice date is still pending.
      if (saved.lap === pending.lap && previous?.status === "helped" && attempt.status === "helped"
        && attempt.day > previous.day) {
        entries[id] = attempt;
        changed = true;
      }
      continue;
    }
    // A start never erases an answer. After first contact, a new answer
    // in another tab takes precedence, even if it is only a reveal.
    if (previous && !answered(id, attempt)) continue;
    const latest = previous && previous.day > attempt.day ? previous : attempt;
    let result = attempt;
    if (previous && answered(id, previous)) {
      if (before && !sameEntry(previous, before.entries[id])) continue;
      // On first contact, keep the completed answer over a reveal in either tab.
      const pendingDone = attempt.status !== "practicing";
      const savedDone = previous.status !== "practicing";
      if (!before && pendingDone !== savedDone) result = pendingDone ? attempt : previous;
      else result = latest;
    }
    if (result.day < latest.day) result = { ...result, day: latest.day };
    if (result === previous) continue;
    entries[id] = result;
    changed = true;
  }
  return changed ? { ...saved, entries, completed } : saved;
}

function currentEdition(saved: Progress): Progress {
  if (saved.edition === edition) return { ...saved, ...catalog };
  return {
    ...saved, ...catalog, completed: 0, priorEdition: saved.edition,
    inherited: typeof saved.lap === "number" ? ogura.length : Math.max(saved.inherited ?? 0, saved.completed),
  };
}

// Another tab may have changed only a different exercise during an outage.
// Compare both snapshots in the current edition, keeping the other tab's entries.
function recoverCompletions(saved: Progress, pending: Progress, pausedAt: string): Progress {
  const before = currentEdition(JSON.parse(pausedAt));
  if (Object.keys(before.entries).some(id => !Object.hasOwn(saved.entries, id))) return saved;
  if (saved.lap === before.lap && saved.completed < before.completed) return saved;
  // Until the first run is written, both tabs share it. If this tab
  // already finished it and restarted, the other tab's first write
  // still belongs to the previous run.
  const sameRun = saved.lap === before.lap || (!hasRun(before) && firstRun(saved));
  saved = recoverAttempts(saved, pending, before);
  if (!sameRun) return saved;
  const restarted = pending.lap !== undefined && saved.lap !== pending.lap;
  if (!restarted && saved.completed >= pending.completed) return saved;
  const entries = { ...saved.entries };
  // A restart can follow an unsaved completion of the previous lap's last poem.
  const missing = restarted ? ogura : ogura.slice(saved.completed, pending.completed);
  for (const item of missing) {
    const id = key(item, "hundred");
    const result = pending.entries[id];
    if (result?.status !== "helped") return saved;
    const last = entries[id];
    if (last?.status !== "helped" || last.day < result.day) {
      entries[id] = last && last.day > result.day ? { ...result, day: last.day } : result;
    }
  }
  // A restart has its own position, regardless of updates to the old run.
  return { ...saved, entries, completed: pending.completed, ...(restarted && { lap: pending.lap, inherited: ogura.length }) };
}

// FNV-1a detects accidental changes to a saved set, including to an
// otherwise valid date or position. Earlier records rely on the schema.
function serialize(progress: Progress) {
  const raw = JSON.stringify(progress);
  let checksum = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) checksum = Math.imul(checksum ^ raw.charCodeAt(i), 0x01000193);
  return JSON.stringify({ ...progress, checksum: checksum >>> 0 });
}

function parseProgress(raw: string): Progress | undefined {
  try {
    const saved: unknown = JSON.parse(raw);
    if (!object(saved)) return;
    const legacy = !Object.hasOwn(saved, "recordId") && !Object.hasOwn(saved, "checksum");
    delete saved.checksum;
    // Check the complete stored string, including duplicate keys and the checksum.
    if (!valid(saved) || (legacy ? JSON.stringify(saved) : serialize(saved)) !== raw) return;
    if (legacy && Object.values(saved.entries).some(item => item.answerId)) return;
    return currentEdition(saved);
  } catch { return; }
}

// undefined means storage access failed. A readable but invalid value (null)
// remains protected and allows practice in memory. An empty store is a Session.
export function readProgress(current?: Session, reload = false): Session | null | undefined {
  // A transient read failure must not select a stale poem on this action.
  let previous = readStored();
  if (previous === undefined) previous = readStored();
  if (previous === undefined) return;
  if (current?.screenOnly) current = current.beforeCorruption;
  try {
    // A manual reload must distinguish an unchanged record after a read
    // failure from an actual pending write against the same saved value.
    if (previous === current?.previous || (!reload && previous === current?.pausedAt)) return current;
    const progress = previous === null ? emptyProgress() : parseProgress(previous);
    if (!progress) return null;
    if (current && savedSet(current) && savedSet(current) !== savedSet({ progress, previous })) return { progress, previous };
    if (current && current.previous === undefined) {
      const held = current.held;
      let recovered = held && held.progress.recordId === progress.recordId
        ? recoverCompletions(progress, held.progress, held.baseline) : progress;
      if (current.pausedAt == null) {
        recovered = previous === null && Object.keys(current.progress.entries).length
          ? current.progress : recoverAttempts(recovered, current.progress);
      } else if (previous !== null) {
        recovered = recoverCompletions(progress, current.progress, current.pausedAt);
      }
      if (recovered !== progress) {
        return { progress: recovered, pausedAt: previous, ...(reload && { pendingAfterReload: true }) };
      }
    }
    return { progress, previous };
  } catch { return null; }
}

// Only the caller confirming this answer needs the stop signal. Do not put
// the answer in pending progress, even when the final comparison fails.
type SaveResult = Session & { stopped?: true };

export function saveProgress(original: Session, round: Round, restart = false, opened = openedProgress(original)): SaveResult {
  const current = readForPractice(original);
  if (current === undefined && round.status === "done" && opened.recordId) {
    return { ...original, stopped: true };
  }
  const session = current ?? pause(original);
  if (session.screenOnly) return saveCurrent(session, round, restart);
  // Once identified, only the original saved set can receive this answer.
  const answering = round.status === "done" || (memoryMode(round.mode) && round.usedModel);
  if (answering && opened.screenOnly) return session;
  const held = answering && opened.recordId && session.held?.progress.recordId === opened.recordId ? session.held : undefined;
  const owner = held ? { progress: held.progress, pausedAt: held.baseline } : session;
  if (answering && (opened.lap === "deleted" || (opened.recordId && opened.recordId !== savedSet(owner)))) return session;
  if (round.mode === "hundred" && opened.lap !== null && opened.lap !== runId(owner)
    && !(opened.lap === "new" && firstRun(owner.progress, owner.pausedAt))) return session;
  if (held) return { ...session, held: { ...held, progress: recordAttempt(held.progress, round) } };
  return saveCurrent(session, round, restart);
}

// Starting a poem uses the same snapshot for selection and recording.
export function saveCurrent(session: Session, round: Round, restart = false): SaveResult {
  let baseline = session.progress;
  if (round.mode === "hundred" && restart && baseline.completed === ogura.length) {
    baseline = { ...baseline, completed: 0, lap: randomRequestId(), inherited: ogura.length };
  }
  const progress = recordAttempt(baseline, round);
  if (session.screenOnly) return { ...session, progress };
  // Only the saved value tells us whether an in-memory result still needs writing.
  const expected = session.previous === undefined ? session.pausedAt : session.previous;
  const actual = expected === undefined ? undefined : readStored();
  // The final comparison may be the first read of a corrupt value.
  if (typeof actual === "string" && actual !== expected && !parseProgress(actual)) {
    return { ...screenOnly(session), progress };
  }
  if (expected !== undefined && actual === undefined && round.status === "done" && savedSet(session)) {
    return { ...session, stopped: true };
  }
  try {
    if (expected !== undefined && actual === expected) {
      // Another exercise may be the first successful write after an outage.
      // Assign an ID when a new run first reaches storage, regardless of mode.
      // A prior edition can also have 100 retained results. Keep its
      // legacy identity if the history still fits without a new run ID.
      const newRun = progress.lap === undefined && hasRun(progress)
        && (runId(session) === "new" || (progress.inherited === ogura.length && !valid(progress)));
      const saved = {
        ...progress,
        ...(newRun && { lap: randomRequestId() }),
        ...(expected === null && { recordId: randomRequestId() }),
      };
      if (!valid(saved)) return pause(session, progress);
      const previous = serialize(saved);
      if (previous !== expected) localStorage.setItem(progressKey, previous);
      return { progress: saved, previous };
    }
  } catch { /* Keep playing in memory without replacing the stored record. */ }
  return pause(session, progress);
}
