// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import course from "virtual:kana-training";
import { KanaHistory } from "./history";
import { frontier, initialProgress, parseProgress, type Change, type Progress } from "./progress";

const trial: Change = { type: "finish", entry: { task: course[0].lessons[0], from: "new" }, misses: 3 };
const five: Change = { type: "finish", entry: { task: course[1].exam!, from: "exam" }, misses: 0, stamp: "solo" };
const four: Change = { type: "finish", entry: { task: course[2].exam!, from: "exam" }, misses: 0, stamp: "guided" };
const setting: Change = { type: "settings", patch: { guide: false } };
const prior = { count: 2, previous: "前回" };
let serial = 0;

function fake(record: Progress | null = null) {
  const key = "history-test-" + serial++;
  let raw = record === null ? null : JSON.stringify(record);
  let readError = false, writeError = false;
  const env = {
    read: vi.fn(() => {
      if (readError) throw new Error("読めない");
      return raw;
    }),
    write: vi.fn((name: string, text: string) => {
      if (writeError) throw new Error("保存できない");
      expect(name).toBe(key);
      raw = text;
    }),
    lock: vi.fn(async (name: string, fn: () => void) => {
      expect(name).toBe(key);
      fn();
    }),
  };
  return { key, env, visit: () => new KanaHistory(course, key, env),
    get: () => parseProgress(raw), set: (p: Progress) => { raw = JSON.stringify(p); },
    readError: (b = true) => { readError = b; }, writeError: (b = true) => { writeError = b; } };
}

describe("かな入力の排他保存と一時記録", () => {
  it.each([true, false])("交代後は設定と完了を画面内にも反映しない。保存停止 %s", async stopped => {
    const f = fake();
    f.readError(stopped);
    const visit = new KanaHistory(course, f.key, f.env, () => false);
    expect(visit.snapshot.stopped).toBe(stopped);
    expect(await visit.change(setting)).toBe(false);
    expect(await visit.change(trial)).toBe(false);
    expect(visit.snapshot.progress).toEqual(initialProgress());
    expect(f.env.lock).not.toHaveBeenCalled();
  });

  it("初期世代0を共有し、ロック内で最後の記録と今回の項目だけを合わせる", async () => {
    const f = fake();
    const a = f.visit(), b = f.visit();
    expect(a.snapshot.progress.generation).toBe(0);
    await a.change(trial);
    await a.change(five);
    await b.change(setting);
    await b.change(trial);
    await b.change({ ...five, stamp: undefined });
    expect(f.get()).toMatchObject({ resume: "jk-g4-hg", guide: false, exams: { "jk-g5-exam": ["solo"] } });
    await a.change({ type: "settings", patch: { cheer: true } });
    expect(b.refresh().progress).toEqual({ ...f.get(), guide: false, cheer: true });
    expect(f.env.lock).toHaveBeenCalledTimes(6);
  });

  it("保存待ち、未保存の結果、停止中だが未保存結果なしを区別する", async () => {
    const f = fake(), a = f.visit();
    const states: string[] = [];
    a.subscribe(() => states.push(a.reloadState));
    await a.change(trial);
    expect(states).toEqual(["saving", "saved"]);
    f.writeError();
    const settings = a.change(setting);
    const result = a.change(five);
    expect(a.reloadState).toBe("saving");
    await Promise.all([settings, result]);
    expect(a.reloadState).toBe("unsaved");
    f.writeError(false);
    expect(await a.clear(a.snapshot.identity)).toBe(true);
    expect(a.reloadState).toBe("saved");
    expect(a.snapshot.stopped).toBe(true);
    await a.change(trial);
    expect(a.reloadState).toBe("unsaved");
    expect(f.get().completed).toEqual({});
    a.leave();
    expect(f.visit().reloadState).toBe("saved");
  });

  it("保存中も画面は次の操作を受け、失敗と後続の操作を画面にだけ反映する", async () => {
    const f = fake(), a = f.visit();
    await a.change(trial);
    f.writeError();
    const first = a.change(five);
    const second = a.change(four);
    expect(frontier(course, a.snapshot.progress)).toBe(3);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    f.writeError(false);
    await a.change(setting);
    expect(a.refresh().progress.guide).toBe(false);
    expect(frontier(course, a.snapshot.progress)).toBe(3);
    expect(f.env.write).toHaveBeenCalledTimes(2);
    expect(f.get().exams).toEqual({});
    a.attempts.set("x", prior);
    a.leave();
    const other = fake().visit();
    expect(await other.change(trial)).toBe(true);
    const again = f.visit();
    expect(again.snapshot.stopped).toBe(true);
    expect(again.attempts.get("x")).toEqual(prior);
    expect(again.snapshot.progress.guide).toBe(true);
    expect(frontier(course, again.snapshot.progress)).toBe(1);
    await again.change(five);
    expect(frontier(course, f.get())).toBe(1);
  });

  it("初回に読めなければ既存の記録を上書きせず、本人を確認し直しても保存は停止", async () => {
    const f = fake(initialProgress(7));
    f.readError();
    const a = f.visit();
    const { identity } = a.snapshot;
    expect(a.snapshot).toMatchObject({ unknown: true, stopped: true });
    await a.change(trial);
    f.readError(false);
    expect(a.refresh().identity).toBe(identity);
    expect(await a.clear(identity)).toBe(false);
    expect(f.env.write).not.toHaveBeenCalled();
    a.attempts.set("x", prior);
    a.leave();
    const next = f.visit();
    expect(next.snapshot).toMatchObject({ unknown: false, stopped: true, progress: initialProgress(7) });
    expect(next.attempts.get("x")).toEqual(prior);
    expect(await next.clear(identity)).toBe(false);
    expect(await next.clear(next.snapshot.identity)).toBe(true);
    expect(next.snapshot).toMatchObject({ stopped: true, progress: initialProgress(8) });
    expect(next.attempts.size).toBe(0);
    await next.change(trial);
    expect(f.get()).toEqual(initialProgress(8));
  });

  it("ロックがないときは読めた記録から始め、消去の失敗でも画面の進捗を保つ", async () => {
    const f = fake();
    await f.visit().change(trial);
    const a = new KanaHistory(course, f.key, { ...f.env, lock: undefined });
    expect(a.snapshot).toMatchObject({ stopped: true, unknown: false });
    await a.change(five);
    expect(await a.clear(a.snapshot.identity)).toBe(false);
    expect(frontier(course, a.snapshot.progress)).toBe(2);
    expect(frontier(course, f.get())).toBe(1);
  });

  it("保存途中に別タブが消去したら古い操作を実行せず、画面と受験回数を破棄する", async () => {
    const f = fake();
    const a = f.visit();
    a.attempts.set("x", prior);
    const before = a.snapshot.identity;
    f.env.lock.mockImplementationOnce(async (_key, fn) => { f.set(initialProgress(1)); fn(); });
    const saves = [a.change(trial), a.change(five), a.change(four)];
    expect(await Promise.all(saves)).toEqual([false, false, false]);
    expect(a.snapshot.identity).not.toBe(before);
    expect(a.attempts.size).toBe(0);
    expect(f.env.write).not.toHaveBeenCalled();
    expect(f.get()).toEqual(initialProgress(1));
    expect(a.snapshot.progress).toEqual(initialProgress(1));
    expect(await a.change({ ...trial, misses: 1 })).toBe(true);
    const saved = {
      ...initialProgress(), generation: 1, resume: course[1].lessons[0].id, resumeEpoch: 1,
      completed: { "jk-trial": { revision: course[0].lessons[0].revision, misses: 1 } },
    };
    expect(f.env.write).toHaveBeenCalledOnce();
    expect(f.get()).toEqual(saved);
    expect(a.snapshot.progress).toEqual(saved);
    expect(await a.clear(before)).toBe(false);
    expect(f.get()).toEqual(saved);
    expect(a.snapshot.progress).toEqual(saved);
  });

  it("停止中は別タブの設定を取り込まず、消去があれば新しい世代の仮入部から再開", async () => {
    const f = fake();
    const a = f.visit();
    await a.change(trial);
    f.readError();
    a.refresh();
    f.readError(false);
    f.set({ ...initialProgress(), cheer: true });
    expect(a.refresh().progress.cheer).toBe(false);
    expect(frontier(course, a.snapshot.progress)).toBe(1);
    f.set({ ...initialProgress(1), cheer: true });
    expect(a.refresh().progress).toEqual(initialProgress(1));
    expect(a.snapshot.stopped).toBe(true);
  });

  it("保存先を切り替える前の要求は、同じ人が戻っても再開しない", async () => {
    const f = fake(), a = f.visit();
    const { identity } = a.snapshot;
    expect(a.isCurrent(identity)).toBe(true);
    const save = a.change(trial);
    a.leave();
    expect(a.isCurrent(identity)).toBe(false);
    const b = f.visit();
    expect(b.isCurrent(identity)).toBe(false);
    await b.change(setting);
    expect(await save).toBe(false);
    expect(f.get().completed).toEqual({});
    expect(f.get().guide).toBe(false);
    expect(f.env.write).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("読み出せないときも消去通知は受け取る。初回から読めない場合 %s", async unknown => {
    const f = fake(initialProgress(3));
    f.readError(unknown);
    const a = f.visit();
    f.readError();
    a.connect();
    const erase = (from: number, to: number) => window.dispatchEvent(new StorageEvent("storage", {
      key: f.key, oldValue: JSON.stringify(initialProgress(from)), newValue: JSON.stringify(initialProgress(to)),
    }));
    try {
      const { identity } = a.snapshot;
      await a.change(trial);
      a.attempts.set("x", prior);
      erase(3, 3);
      expect(a.snapshot.identity).toBe(identity);
      erase(3, 4);
      expect(a.isCurrent(identity)).toBe(false);
      expect(a.attempts.size).toBe(0);
      expect(a.snapshot).toMatchObject({ unknown: false, stopped: true, progress: initialProgress(4) });
      await a.change(trial);
      erase(2, 3);
      erase(3, 4);
      expect(a.snapshot.progress.generation).toBe(4);
      expect(frontier(course, a.snapshot.progress)).toBe(1);
      expect(f.env.write).not.toHaveBeenCalled();
    } finally {
      a.leave();
    }
  });

  it("世代不明で再入室しても、すでに確認済みの消去通知で一時記録を失わない", async () => {
    const f = fake(initialProgress(4));
    f.visit().leave();
    f.readError();
    const again = f.visit();
    again.connect();
    try {
      await again.change(trial);
      const { identity } = again.snapshot;
      const erase = (n: number) => window.dispatchEvent(new StorageEvent("storage", {
        key: f.key, oldValue: JSON.stringify(initialProgress(n - 1)), newValue: JSON.stringify(initialProgress(n)),
      }));
      erase(3);
      erase(4);
      expect(again.snapshot.identity).toBe(identity);
      expect(again.snapshot.unknown).toBe(true);
      expect(frontier(course, again.snapshot.progress)).toBe(1);
      erase(5);
      expect(again.snapshot.progress).toEqual(initialProgress(5));
    } finally { again.leave(); }
  });

  it("世代不明で再入室したら、以前の世代と別タブの通常保存を比べて消去と誤認しない", async () => {
    const f = fake(initialProgress(0));
    f.visit().leave();
    f.set(initialProgress(1));
    f.readError();
    const again = f.visit();
    const { identity } = again.snapshot;
    again.connect();
    try {
      await again.change(trial);
      const update = (n: number) => window.dispatchEvent(new StorageEvent("storage", {
        key: f.key, oldValue: JSON.stringify(initialProgress(1)), newValue: JSON.stringify({ ...initialProgress(n), guide: false }),
      }));
      update(1);
      expect(again.snapshot.unknown).toBe(true);
      expect(again.snapshot.identity).toBe(identity);
      expect(frontier(course, again.snapshot.progress)).toBe(1);
      update(2);
      expect(again.snapshot.identity).not.toBe(identity);
      expect(again.snapshot.progress).toEqual(initialProgress(2));
    } finally { again.leave(); }
  });

  it("消去を重ねて受け付けず、失敗を表示し、再確認した消去で解除する", async () => {
    const f = fake(), a = f.visit();
    await a.change(trial);
    const { identity } = a.snapshot;
    f.writeError();
    const pending = a.clear(identity);
    expect(a.snapshot.erasure).toBe("pending");
    const change = a.change(setting);
    expect(a.snapshot.progress.guide).toBe(true);
    expect(await a.clear(identity)).toBe(false);
    expect(await pending).toBe(false);
    expect(await change).toBe(false);
    expect(a.snapshot.erasure).toBe("failed");
    a.dismissEraseFailure();
    expect(a.snapshot.erasure).toBeUndefined();
    f.writeError(false);
    expect(await a.clear(identity)).toBe(true);
    expect(a.snapshot.erasure).toBeUndefined();
    expect(a.snapshot.stopped).toBe(true);
  });
});
