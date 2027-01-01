import type { Attempt, Course } from "../../../shared/kana-training";
import { applyChange, initialProgress, parseProgress, type Change, type Progress } from "./progress";

interface Environment {
  read(key: string): string | null;
  write(key: string, value: string): void;
  lock?(name: string, operation: () => void): Promise<void>;
}

function browser(): Environment {
  const env: Environment = {
    read: key => localStorage.getItem(key),
    write: (key, value) => localStorage.setItem(key, value),
  };
  try {
    if (navigator.locks?.request) env.lock = (key, operation) => navigator.locks.request(key, { mode: "exclusive" }, operation);
  } catch { /* A restricted browsing context may deny access to the API. */ }
  return env;
}

interface PageRecord {
  stopped: boolean;
  generation?: number;
  attempts: Map<string, Attempt>;
  queue: Promise<void>;
}

// Only these fields survive leaving a participant. In particular, never
// attach an unsaved grade, setting, result or pending request to a new visit.
const page = new Map<string, PageRecord>();
function pageRecord(key: string) {
  if (!page.has(key)) page.set(key, { stopped: false, attempts: new Map(), queue: Promise.resolve() });
  return page.get(key)!;
}

interface Snapshot {
  progress: Progress;
  stopped: boolean;
  unknown: boolean;
  unsaved: boolean;
  identity: object;
  erasure?: "pending" | "failed";
}

// Kept by the owner of the personal page or the room admission. A view
// ends its own input and start requests without cancelling accepted writes.
export interface KanaSlot {
  current?: KanaHistory;
  checkMember?: () => boolean;
  currentNickname?: () => string;
}

export class KanaHistory {
  private course: Course;
  private key: string;
  private env: Environment;
  private memory: PageRecord;
  private view: Snapshot;
  private listeners = new Set<() => void>();
  private observers = new Set<(value: Progress) => void>();
  private pending: Change[] = [];
  private events?: AbortController;
  private active = true;
  private checkMember: () => boolean;

  constructor(course: Course, key: string, env = browser(), checkMember = () => true) {
    this.checkMember = checkMember;
    this.course = course;
    this.key = key;
    this.env = env;
    this.memory = pageRecord(key);
    let progress = initialProgress();
    let unknown = false;
    try {
      progress = this.read();
      if (this.memory.generation !== undefined && this.memory.generation !== progress.generation) this.memory.attempts.clear();
      this.memory.generation = progress.generation;
    } catch {
      unknown = true;
    }
    if (unknown || !env.lock) this.memory.stopped = true;
    this.view = { progress, unknown, unsaved: false, stopped: this.memory.stopped, identity: {} };
  }

  get attempts() { return this.memory.attempts; }
  isCurrent(identity: object) { return this.active && this.view.identity === identity; }
  get snapshot() { return this.view; }
  get reloadState() {
    if (this.view.erasure === "pending") return "clearing";
    if (this.pending.length) return "saving";
    return this.view.unsaved ? "unsaved" : "saved";
  }
  getSnapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  // A start request can be invalidated by an intermediate state, even
  // when the latest stored record is back to the one on screen.
  observeChanges(listener: (value: Progress) => void) {
    this.observers.add(listener);
    return () => { this.observers.delete(listener); };
  }

  connect() {
    this.active = true;
    if (this.events) { this.refresh(); return; }
    this.events = new AbortController();
    const { signal } = this.events;
    window.addEventListener("storage", event => {
      if (event.key !== this.key && event.key !== null) return;
      try { if (event.storageArea && event.storageArea !== localStorage) return; } catch { /* use event values */ }
      if (event.newValue) {
        try {
          const next = parseProgress(event.newValue);
          // An erase notification remains authoritative even if getItem
          // is failing. Do not go backwards on a delayed event.
          const before = this.view.unknown
            ? Math.max(this.memory.generation ?? 0, parseProgress(event.oldValue).generation)
            : this.view.progress.generation;
          if (next.generation > before) this.reset(next);
          else if (!this.view.stopped && next.generation === before) {
            const progress = this.withPending(next);
            for (const observer of this.observers) observer(progress);
          }
        } catch { /* Fall back to a fresh read below. */ }
      }
      this.refresh();
    }, { signal });
    const refresh = () => { if (!document.hidden) this.refresh(); };
    for (const name of ["focus", "pageshow"]) window.addEventListener(name, refresh, { signal });
    document.addEventListener("visibilitychange", refresh, { signal });
    this.refresh();
  }

  leave() {
    this.active = false;
    this.events?.abort();
    this.events = undefined;
    this.pending = [];
  }

  private read() {
    return parseProgress(this.env.read(this.key));
  }

  private show(snapshot: Snapshot) {
    this.view = snapshot;
    for (const notify of this.listeners) notify();
  }

  private stop() {
    this.memory.stopped = true;
    const unsaved = this.view.unsaved || this.pending.some(op => op.type === "finish");
    this.pending = [];
    if (!this.view.stopped) this.show({ ...this.view, stopped: true, unsaved });
  }

  private reset(record: Progress) {
    this.pending = [];
    this.memory.attempts.clear();
    this.memory.generation = record.generation;
    const progress = this.view.stopped ? initialProgress(record.generation) : record;
    this.show({ ...this.view, identity: {}, unknown: false, progress, unsaved: false, erasure: undefined });
  }

  private withPending(record: Progress) {
    return this.pending.reduce((p, op) => applyChange(this.course, p, op), record);
  }

  private merge(record: Progress, settled = false) {
    if (this.view.stopped) return;
    const progress = this.withPending(record);
    // The final write also releases the reload guard when the optimistic
    // progress was identical to what was committed.
    if (settled || JSON.stringify(progress) !== JSON.stringify(this.view.progress)) this.show({ ...this.view, progress });
  }

  private current(record: Progress) {
    if (record.generation === this.view.progress.generation) return true;
    if (record.generation > this.view.progress.generation) this.reset(record);
    else this.stop();
    return false;
  }

  refresh() {
    if (!this.active || !this.checkMember() || this.view.unknown) return this.view;
    try {
      const record = this.read();
      if (this.current(record)) this.merge(record);
    } catch {
      this.stop();
    }
    return this.view;
  }

  // Serialize even across a quick leave/re-entry. Inside the lock there is
  // no await between checking identity, reading, merging and writing.
  private enqueue(change: Change | null) {
    const { identity } = this.view;
    const live = () => this.isCurrent(identity) && (!change || !this.view.stopped);
    let success = false;
    const commit = () => {
      if (!live() || !this.checkMember()) return;
      try {
        const saved = this.read();
        if (!this.current(saved)) return;
        if (!change && saved.generation === Number.MAX_SAFE_INTEGER) throw new Error("世代の上限");
        const next = change ? applyChange(this.course, saved, change) : initialProgress(saved.generation + 1);
        this.env.write(this.key, JSON.stringify(next));
        success = true;
        if (!change) this.reset(next);
        else {
          this.pending.shift();
          this.merge(next, !this.pending.length);
        }
      } catch {
        // A synchronous exception escaping a Web Locks callback can also
        // surface as a page error in Firefox, even when request() is caught.
        if (live()) this.stop();
      }
    };
    const operation = async () => {
      if (!live()) return;
      try {
        if (!this.env.lock) throw new Error("Web Locks");
        await this.env.lock(this.key, commit);
      } catch {
        if (live()) this.stop();
      }
    };
    this.memory.queue = this.memory.queue.then(operation, operation);
    return this.memory.queue.then(() => success);
  }

  change(op: Change) {
    if (!this.active || this.view.erasure === "pending" || !this.checkMember()) return Promise.resolve(false);
    const pending = !this.view.stopped;
    if (pending) this.pending.push(op);
    const result = pending ? this.enqueue(op) : Promise.resolve(false);
    const unsaved = this.view.unsaved || (!pending && op.type === "finish");
    this.show({ ...this.view, unsaved, progress: applyChange(this.course, this.view.progress, op) });
    return result;
  }

  dismissEraseFailure() {
    if (this.view.erasure === "failed") this.show({ ...this.view, erasure: undefined });
  }

  async clear(identity: object) {
    if (!this.isCurrent(identity) || this.view.unknown || this.view.erasure === "pending" || !this.checkMember()) return false;
    this.show({ ...this.view, erasure: "pending" });
    const cleared = await this.enqueue(null);
    if (!cleared && this.isCurrent(identity)) this.show({ ...this.view, erasure: "failed" });
    return cleared;
  }
}
