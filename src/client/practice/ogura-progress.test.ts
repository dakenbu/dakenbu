// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { ogura } from "../../shared/ogura";
import { start, update } from "./classics";
import { createOguraTyping } from "./ogura-typing";
import { emptyProgress, entry, loadProgress, openedProgress, progressKey, readProgress, record, refreshProgress, saveCurrent, saveProgress, selectPoems, todayPoem } from "./ogura-progress";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(progressKey);
});

test("番号は完全一致。作者の異読、句境界をまたぐ本文・読みと状況を組み合わせる", () => {
  const progress = emptyProgress();
  const find = (author: string, upper: string) => selectPoems(progress, "lower", { author, upper, status: "fresh" });
  expect(selectPoems(progress, "full", { number: "1" })).toEqual([ogura[0]]);
  expect(find("在原業平", "ぶる神代")).toEqual([ogura[16]]);
  for (const name of ["ありはら", "ありわら"]) expect(find(name, "ぶるかみ")).toEqual([ogura[16]]);
  expect(find("天智", "ぶるかみ")).toEqual([]);
});

for (const mode of ["author", "lower", "kimari"] as const) {
  test(mode + " 苦手と自力は直近の開示・完了時にだけ切り替わる", () => {
    const first = start(ogura[0], mode);
    const shown = update(first, { type: "show" });
    let progress = record(emptyProgress(), first);
    const weak = () => selectPoems(progress, mode, { weak: true });
    expect(weak()).toEqual([]);
    expect(entry(progress, first.item, mode)).toMatchObject({ status: "practicing", usedModel: false });
    progress = record(progress, shown);
    expect(weak()).toEqual([first.item]);
    expect(selectPoems(progress, mode, { weak: true, number: "2" })).toEqual([]);
    expect(selectPoems(progress, mode, { weak: true, status: "helped" })).toEqual([]);
    expect(record(progress, first)).toBe(progress);
    const { engine } = createOguraTyping(first);
    expect(engine.inputKey("!").accepted).toBe(false);
    expect(record(progress, update(first, { type: "complete", answer: engine.getDisplayState() }))).toBe(progress);
    progress = record(progress, { ...shown, status: "done" });
    expect(weak()).toEqual([first.item]);
    expect(entry(progress, first.item, mode)?.status).toBe("helped");
    progress = record(progress, { ...first, status: "done" });
    expect(weak()).toEqual([]);
    expect(record(progress, first)).toBe(progress);
    expect(entry(progress, first.item, mode)?.status).toBe("solo");
    expect(entry(progress, first.item, "full")).toBeUndefined();
    progress = record(progress, shown);
    expect(entry(progress, first.item, mode)).toMatchObject({ status: "practicing", usedModel: true });
    expect(weak()).toEqual([first.item]);
  });
}

test("日本時間の零時に今日の一首と記録日が変わる", () => {
  const before = new Date("2026-12-31T14:59:59.999Z");
  const after = new Date("2026-12-31T15:00:00Z");
  const item = todayPoem(before);
  expect(todayPoem(new Date("2026-12-30T15:00:00Z"))).toBe(item);
  expect(todayPoem(after)).toBe(ogura[item.number % 100]);
  const round = start(item, "full");
  const progress = record(emptyProgress(), round, before);
  expect(entry(progress, item, "full")?.day).toBe("2026-12-31");
  expect(entry(record(progress, { ...round, status: "done" }, after), item, "full")?.day).toBe("2027-01-01");
});

test("百首通しは各首の途中・確定直後に再開でき、重複確定や他モードでは進まない", () => {
  let session = loadProgress();
  for (const item of ogura) {
    const round = start(item, "hundred");
    saveProgress(session, round);
    session = loadProgress();
    expect(session.progress.completed).toBe(item.number - 1);
    const done = { ...round, status: "done" } as const;
    saveProgress(session, done);
    session = loadProgress();
    expect(session.progress.completed).toBe(item.number);
    expect(entry(session.progress, item, "hundred")?.status).toBe("helped");
    expect(record(session.progress, done)).toBe(session.progress);
    expect(record(session.progress, start(item, "full")).completed).toBe(item.number);
  }
  expect(loadProgress().progress.completed).toBe(100);
});

test("別版の結果と通し位置を現行版に持ち込まない", () => {
  const old = { ...ogura[0], revision: 2 };
  const progress = record(emptyProgress(), { ...start(old, "hundred"), status: "done" });
  progress.edition = "2" + progress.edition.slice(1);
  localStorage.setItem(progressKey, JSON.stringify(progress));
  const session = loadProgress();
  expect(session.previous).toBeDefined();
  expect(session.progress.completed).toBe(0);
  expect(entry(session.progress, ogura[0], "hundred")).toBeUndefined();
  expect(entry(session.progress, old, "hundred")?.status).toBe("helped");
});

test("破損・未知形式・読み込み後に変化した値を上書きしない", () => {
  const base = emptyProgress();
  const round = start(ogura[0], "lower");
  const attempt = record(base, round);
  for (const raw of ["{", "null", JSON.stringify({ ...base, version: 2 }), JSON.stringify({ ...base, completed: 1 }),
    JSON.stringify({ ...base, extra: true }), JSON.stringify({ ...attempt, entries: { "lower:ogura-001:1": {} } })]) {
    localStorage.setItem(progressKey, raw);
    const session = loadProgress();
    expect(session.previous).toBeUndefined();
    expect(saveProgress(session, round).progress).toEqual(attempt);
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
  localStorage.removeItem(progressKey);
  const session = loadProgress();
  localStorage.setItem(progressKey, "changed");
  const broken = refreshProgress(session);
  expect(broken).toEqual({ progress: session.progress, screenOnly: true });
  expect(saveProgress(session, round).previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe("changed");
  localStorage.removeItem(progressKey);
  expect(refreshProgress(broken)).toEqual(session);
});

test("初期の破損中の正解と開いたままの回答を削除後の空の保存先に持ち込まない", () => {
  localStorage.setItem(progressKey, "{");
  const first = start(ogura[0], "hundred");
  const completed = saveProgress(saveCurrent(loadProgress(), first), { ...first, status: "done" });
  expect(completed.progress.completed).toBe(1);
  const author = start(ogura[0], "author");
  const active = saveCurrent(completed, author);
  expect(localStorage.getItem(progressKey)).toBe("{");

  localStorage.removeItem(progressKey);
  const recovered = saveProgress(active, { ...author, status: "done" });
  expect(localStorage.getItem(progressKey)).toBeNull();
  expect(recovered).toEqual({ progress: emptyProgress(), previous: null });
  saveCurrent(recovered, first);
  const { progress } = loadProgress();
  expect(progress.completed).toBe(0);
  expect(entry(progress, first.item, first.mode)?.status).toBe("practicing");
});

for (const mode of ["full", "lower", "author", "kimari", "hundred"] as const) {
  for (const when of ["確定前", "確定後"]) {
    test(`${mode} 破損中の出題は${when}に元の記録が戻っても反映しない`, () => {
      const original = saveCurrent(loadProgress(), start(ogura[2], "author"));
      localStorage.setItem(progressKey, "{");
      const first = start(ogura[0], mode);
      const active = saveCurrent(refreshProgress(original), first);
      const opened = openedProgress(active);
      if (when === "確定前") localStorage.setItem(progressKey, original.previous!);
      const result = saveProgress(active, { ...first, status: "done" }, false, opened);
      expect(result.stopped).toBeUndefined();
      if (when === "確定後") {
        expect(entry(result.progress, first.item, mode)?.status).toBe(first.usedModel ? "helped" : "solo");
        expect(localStorage.getItem(progressKey)).toBe("{");
        localStorage.setItem(progressKey, original.previous!);
      }
      const next = start(ogura[1], "author");
      saveCurrent(refreshProgress(result), next);
      expect(loadProgress().progress).toEqual(record(original.progress, next));
    });
  }
}

for (const when of ["確定時の再読込", "保存直前の照合"]) {
  test(`破損前に開いた歌で${when}に破損を検出したら、画面内だけで正解する`, () => {
    const first = start(ogura[0], "hundred");
    const active = saveCurrent(loadProgress(), first);
    localStorage.setItem(progressKey, "{");
    if (when === "保存直前の照合") vi.spyOn(Storage.prototype, "getItem").mockReturnValueOnce(active.previous!);
    const result = saveProgress(active, { ...first, status: "done" });
    expect(result.stopped).toBeUndefined();
    expect(result.progress.completed).toBe(1);
    expect(localStorage.getItem(progressKey)).toBe("{");
    localStorage.setItem(progressKey, active.previous!);
    saveProgress(result, start(ogura[1], "author"));
    expect(loadProgress().progress.completed).toBe(0);
  });
}

test("読み書きできなくても画面の進捗は更新できる", () => {
  const session = loadProgress();
  const fail = () => { throw Error("unavailable"); };
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(fail);
  const round = start(ogura[0], "author");
  const attempt = record(session.progress, round);
  const memory = saveProgress(session, round);
  expect(memory).toEqual({ progress: attempt, pausedAt: null });
  expect(refreshProgress(memory)).toBe(memory);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(fail);
  expect(refreshProgress(session)).toEqual({ progress: session.progress, pausedAt: null });
  const blocked = loadProgress();
  expect(blocked.previous).toBeUndefined();
  expect(saveProgress(blocked, round)).toEqual({ progress: attempt });
  expect(write).toHaveBeenCalledTimes(1);
});

test("別タブで新しい回の同じ番号まで進んでも前の回の確定を数えない", () => {
  const first = start(ogura[0], "hundred");
  const stale = saveProgress(loadProgress(), first);
  for (const item of ogura) saveCurrent(loadProgress(), { ...start(item, "hundred"), status: "done" });
  const next = saveProgress(loadProgress(), first, true);
  expect(next.progress.completed).toBe(0);
  const current = saveProgress(stale, { ...first, status: "done" });
  expect(current).toEqual(next);
  expect(loadProgress()).toEqual(next);
  saveProgress(current, { ...first, status: "done" });
  expect(loadProgress().progress.completed).toBe(1);
});

test("正解の書込失敗が直ったら同じ日の同じ正解も保存する", () => {
  const round = start(ogura[0], "author");
  const attempt = saveProgress(loadProgress(), round);
  const done = { ...round, status: "done" } as const;
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("quota"); });
  const pending = saveProgress(attempt, done);
  write.mockRestore();
  expect(entry(loadProgress().progress, ogura[0], "author")?.status).toBe("practicing");
  expect(entry(pending.progress, ogura[0], "author")?.status).toBe("solo");
  const saved = saveProgress(saveProgress(pending, round), done);
  expect(entry(loadProgress().progress, ogura[0], "author")?.status).toBe("solo");
  expect(saved.previous).toBeDefined();
});

test("通しの回の識別値が上限でも次の回を保存して再開でき、前の回の確定は無効", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const author = start(ogura[2], "author");
  let progress = record(emptyProgress(), { ...author, status: "done" });
  for (const item of ogura) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  const first = start(ogura[0], "hundred");
  const done = { ...first, status: "done" } as const;
  for (const lap of [max - 1, max]) {
    localStorage.setItem(progressKey, JSON.stringify({ ...progress, lap }));
    const old = loadProgress();
    const next = saveProgress(old, first, true);
    expect(loadProgress().progress.lap).toEqual(expect.any(String));
    expect(saveProgress(old, done)).toEqual(next);
    expect(loadProgress().progress.completed).toBe(0);
    saveProgress(next, done);
    const session = loadProgress();
    expect(session.progress.completed).toBe(1);
    expect(entry(session.progress, author.item, author.mode)?.status).toBe("solo");
    expect(saveProgress(old, done)).toEqual(session);
  }
  for (const lap of [max + 1, 0, 2.5, "3"]) {
    const raw = JSON.stringify({ ...progress, lap });
    localStorage.setItem(progressKey, raw);
    const invalid = loadProgress();
    expect(invalid.previous).toBeUndefined();
    expect(saveProgress(invalid, first, true).previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

test("空の保存先が読めない間に自力正解し、復旧後に同じ歌で再正解すれば保存される", () => {
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
  const round = start(ogura[0], "author");
  const done = { ...round, status: "done" } as const;
  const first = saveProgress(saveProgress(loadProgress(), round), done);
  expect(entry(first.progress, round.item, round.mode)?.status).toBe("solo");
  read.mockRestore();
  expect(localStorage.getItem(progressKey)).toBeNull();
  const recovered = refreshProgress(first);
  const write = vi.spyOn(Storage.prototype, "setItem");
  const saved = saveProgress(saveProgress(recovered, round), done);
  saveProgress(saved, done);
  expect(entry(loadProgress().progress, round.item, round.mode)?.status).toBe("solo");
  expect(write).toHaveBeenCalledTimes(1);
});

test("読み込んだ進捗を別タブが消したら初回読込不能時の記録として復活させない", () => {
  const recorded = saveProgress(loadProgress(), start(ogura[0], "author"));
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
  const paused = refreshProgress(recorded);
  read.mockRestore();
  localStorage.removeItem(progressKey);
  const current = saveProgress(paused, start(ogura[1], "author"));
  expect(entry(current.progress, ogura[0], "author")).toBeUndefined();
  expect(entry(loadProgress().progress, ogura[1], "author")?.status).toBe("practicing");
});

function storeEarlierEdition(completed: number, changed: number) {
  let progress = emptyProgress();
  const previous = ogura.map(item => item.number === changed ? { ...item, revision: 2 } : item);
  progress.edition = previous.map(item => item.revision).join(".");
  for (const item of previous.slice(0, completed)) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
  return previous;
}

test("第2番だけの改訂後、第1番の通し履歴を残して作者当ての自力正解を保存する", () => {
  storeEarlierEdition(1, 2);
  saveProgress(loadProgress(), { ...start(ogura[0], "author"), status: "done" });
  const { progress } = loadProgress();
  expect(progress.completed).toBe(0);
  expect(entry(progress, ogura[0], "hundred")?.status).toBe("helped");
  expect(entry(progress, ogura[0], "author")?.status).toBe("solo");
});

for (const [completed, changed] of [[2, 3], [4, 1], [4, 3], [100, 100]]) {
  test(completed + "首完了後の第" + changed + "番改訂で、次の位置と版別の記録を読み戻せる", () => {
    const previous = storeEarlierEdition(completed, changed);
    expect(loadProgress().progress.completed).toBe(0);
    for (const item of ogura.slice(0, Math.min(completed + 1, 100))) {
      const round = start(item, "hundred");
      saveProgress(saveProgress(loadProgress(), round), { ...round, status: "done" });
      const { progress } = loadProgress();
      expect(progress.completed).toBe(item.number);
      if (changed <= completed) expect(entry(progress, previous[changed - 1], "hundred")?.status).toBe("helped");
    }
    if (completed === 100) {
      saveProgress(loadProgress(), start(ogura[0], "hundred"), true);
      expect(loadProgress().progress).toMatchObject({ completed: 0, lap: expect.any(String) });
    }
  });
}

test("2度目の改訂でも古い通し範囲を現行版の達成に加えずに保つ", async () => {
  const library = await import("../../shared/ogura");
  let original = emptyProgress();
  for (const item of ogura.slice(0, 4)) original = record(original, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(original));
  async function revised(numbers: number[]) {
    const poems = ogura.map(item => numbers.includes(item.number) ? { ...item, revision: 2 } : item);
    vi.resetModules();
    vi.doMock("../../shared/ogura", () => ({ ...library, ogura: poems }));
    return import("./ogura-progress");
  }
  try {
    const second = await revised([6]);
    second.saveProgress(second.loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
    expect(second.loadProgress().progress).toMatchObject({ generation: 2, completed: 1, inherited: 4 });
    const third = await revised([6, 100]);
    third.saveProgress(third.loadProgress(), start(ogura[4], "kimari"));
    const latest = third.loadProgress().progress;
    expect(latest).toMatchObject({ generation: 3, completed: 0, inherited: 4 });
    expect(entry(latest, ogura[3], "hundred")?.status).toBe("helped");
    expect(entry(latest, ogura[4], "kimari")?.status).toBe("practicing");
  } finally {
    vi.doUnmock("../../shared/ogura");
    vi.resetModules();
  }
});

test("以前の完了範囲が不正な値なら元の記録に書き戻さない", () => {
  for (const inherited of [-1, 101, 0.5, "0", null, 1]) {
    const raw = JSON.stringify({ ...emptyProgress(), inherited });
    localStorage.setItem(progressKey, raw);
    const session = loadProgress();
    expect(session.previous).toBeUndefined();
    saveProgress(session, start(ogura[0], "author"));
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

for (const completed of [1, 5, 100]) {
  test("同じ回を別のタブで" + completed + "首終えた翌日に正解しても、日付だけを更新する", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-30T14:59:59.999Z"));
      const round = start(ogura[0], "hundred");
      const tab = saveProgress(loadProgress(), round);
      let elsewhere = tab;
      for (const item of ogura.slice(0, completed)) {
        elsewhere = saveProgress(elsewhere, { ...start(item, "hundred"), status: "done" });
      }
      expect(entry(elsewhere.progress, round.item, round.mode)?.day).toBe("2026-12-30");
      vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
      const done = { ...round, status: "done" } as const;
      saveProgress(tab, done);
      const latest = loadProgress().progress;
      expect(latest.completed).toBe(completed);
      expect(entry(latest, round.item, round.mode)).toEqual({ day: "2026-12-31", status: "helped", usedModel: true });
      expect(record(latest, done, new Date("2026-12-30T14:59:59Z"))).toBe(latest);
      expect(entry(latest, ogura[completed - 1], round.mode)?.day).toBe(completed === 1 ? "2026-12-31" : "2026-12-30");
    } finally {
      vi.useRealTimers();
    }
  });
}

test("現行版でも完了した歌の旧版記録が改訂前の範囲を超えるときは保全する", () => {
  const current = record(emptyProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const complete = entry(current, ogura[0], "hundred")!;
  for (const [id, result] of [
    ["hundred:ogura-001:2", complete],
    ["hundred:ogura-002:2", { ...complete, status: "practicing" }],
  ] as const) {
    const raw = JSON.stringify({ ...current, inherited: 0, entries: { ...current.entries, [id]: result } });
    localStorage.setItem(progressKey, raw);
    const session = saveProgress(loadProgress(), start(ogura[1], "hundred"));
    expect(session.previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

test("新しい回の途中で改訂されても過去の100首の完了を履歴として残す", () => {
  const previous = storeEarlierEdition(100, 50);
  const last = JSON.parse(localStorage.getItem(progressKey)!);
  localStorage.setItem(progressKey, JSON.stringify({ ...last, completed: 2, lap: 2 }));
  saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const { progress } = loadProgress();
  expect(progress).toMatchObject({ inherited: 100, completed: 1 });
  expect(entry(progress, previous[49], "hundred")?.status).toBe("helped");
  expect(entry(progress, ogura[49], "hundred")).toBeUndefined();
});

test("旧版の履歴欄の欠落と、現行版を完走せずに次の回に移った値を拒む", () => {
  let progress = emptyProgress();
  for (const item of ogura) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  const first = "hundred:ogura-001:1";
  const entries = { ...progress.entries, "hundred:ogura-001:2": progress.entries[first] };
  const missing = JSON.stringify({ ...progress, entries });
  const incomplete = JSON.stringify({ ...progress, lap: 2, completed: 0, inherited: 1,
    entries: { ...entries, [first]: { ...progress.entries[first], status: "practicing" } } });
  for (const raw of [missing, incomplete]) {
    localStorage.setItem(progressKey, raw);
    const session = saveProgress(loadProgress(), start(ogura[1], "author"));
    expect(session.previous).toBeUndefined();
    expect(entry(session.progress, ogura[1], "author")?.status).toBe("practicing");
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

for (const completed of [-1, 0, 1, 5]) {
  test("初回読込不能から復旧した時、同じ回の保存済み記録と画面内の完了を保つ (" + completed + ")", () => {
    const author = { ...start(ogura[2], "author"), status: "done" } as const;
    let prior = record(emptyProgress(), author);
    for (const poem of ogura.slice(0, Math.max(completed, 0))) {
      prior = record(prior, { ...start(poem, "hundred"), status: "done" });
    }
    if (completed === 0) prior = record(prior, start(ogura[0], "hundred"));
    localStorage.setItem(progressKey, JSON.stringify(prior));
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const first = start(ogura[0], "hundred");
    const second = start(ogura[1], "hundred");
    let session = saveProgress(loadProgress(), first);
    session = saveProgress(session, { ...first, status: "done" });
    session = saveProgress(session, second);
    read.mockRestore();
    if (completed === 0) session = refreshProgress(session);
    saveProgress(session, { ...second, status: "done" });
    const { progress } = loadProgress();
    expect(progress.completed).toBe(Math.max(completed, 2));
    expect(entry(progress, first.item, "hundred")?.status).toBe("helped");
    expect(entry(progress, second.item, "hundred")?.status).toBe("helped");
    expect(entry(progress, author.item, author.mode)?.status).toBe("solo");
  });
}

function firstWriteFails() {
  const first = start(ogura[0], "hundred");
  const started = saveProgress(loadProgress(), first);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const pending = saveProgress(started, { ...first, status: "done" });
  write.mockRestore();
  expect(pending.previous).toBeUndefined();
  expect(pending.progress.completed).toBe(1);
  expect(loadProgress().progress.completed).toBe(0);
  return pending;
}

for (const same of [true, false]) {
  test("破損前の保存待ちの通し正解だけを元の記録に戻す 同じ記録=" + same, () => {
    const pending = firstWriteFails();
    const original = localStorage.getItem(progressKey)!;
    localStorage.setItem(progressKey, "{");
    const second = start(ogura[1], "hundred");
    // A delayed clear can be the first time this tab sees the broken value.
    const clear = new StorageEvent("storage", { key: null, storageArea: localStorage });
    const active = saveCurrent(refreshProgress(pending, clear), second);
    const result = saveProgress(active, { ...second, status: "done" });
    expect(result.progress.completed).toBe(2);
    localStorage.removeItem(progressKey);
    if (same) localStorage.setItem(progressKey, original);
    else saveCurrent(loadProgress(), start(ogura[0], "hundred"));
    const event = new StorageEvent("storage", { key: progressKey, oldValue: "{", storageArea: localStorage });
    saveCurrent(refreshProgress(result, event), start(ogura[2], "author"));
    const { progress } = loadProgress();
    expect(progress.completed).toBe(same ? 1 : 0);
    expect(entry(progress, ogura[0], "hundred")?.status).toBe(same ? "helped" : "practicing");
    expect(entry(progress, ogura[1], "hundred")).toBeUndefined();
    expect(entry(progress, ogura[2], "author")?.status).toBe("practicing");
  });
}

test("空の保存先に書けなかった破損前の自力正解は、破損中の再挑戦で手本を見ても残す", () => {
  const first = start(ogura[0], "author");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
  const pending = saveProgress(saveCurrent(loadProgress(), first), { ...first, status: "done" });
  write.mockRestore();
  localStorage.setItem(progressKey, "{");
  const retry = saveCurrent(refreshProgress(pending), first);
  const shown = saveProgress(retry, update(first, { type: "show" }));
  expect(entry(shown.progress, first.item, first.mode)?.usedModel).toBe(true);
  localStorage.removeItem(progressKey);
  const next = saveCurrent(loadProgress(), start(ogura[1], "author"));
  saveCurrent(refreshProgress(shown), start(ogura[2], "author"));
  const { progress } = loadProgress();
  expect(progress.recordId).toBe(next.progress.recordId);
  expect(entry(progress, first.item, first.mode)).toEqual(entry(pending.progress, first.item, first.mode));
});

test("確認済みの保存先を確定時に一度だけ読めなくても、再試行で読めたら正解を保存する", () => {
  const first = start(ogura[0], "hundred");
  const tab = saveProgress(loadProgress(), first);
  vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const result = saveProgress(tab, { ...first, status: "done" });
  expect(result.stopped).toBeUndefined();
  expect(loadProgress().progress).toMatchObject({ completed: 1, lap: tab.progress.lap });
});

for (const when of ["確定時の再読込", "保存直前の照合"]) {
  test(when + "で読込例外が続いたら、書込待ちの前の正解だけを復旧後に保存する", () => {
    const pending = firstWriteFails();
    const second = start(ogura[1], "hundred");
    const raw = localStorage.getItem(progressKey);
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    if (when === "保存直前の照合") read.mockReturnValueOnce(raw);
    const write = vi.spyOn(Storage.prototype, "setItem");
    const result = saveProgress(pending, { ...second, status: "done" });
    expect(result.stopped).toBe(true);
    expect(result.progress.completed).toBe(1);
    expect(entry(result.progress, second.item, second.mode)).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    read.mockRestore();
    const reloaded = readProgress(result, true)!;
    expect(reloaded.progress.completed).toBe(1);
    expect(write).not.toHaveBeenCalled();
    saveCurrent(reloaded, start(ogura[2], "author"));
    const saved = loadProgress().progress;
    expect(saved.completed).toBe(1);
    expect(entry(saved, ogura[0], "hundred")?.status).toBe("helped");
    expect(entry(saved, second.item, second.mode)).toBeUndefined();
  });
}

test("空の保存先への初回書込が失敗し確定時にも読めない間は、最初に確認できた記録に正解を反映する", () => {
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("quota"); });
  const tab = saveProgress(loadProgress(), first);
  write.mockRestore();
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
  const pending = saveProgress(tab, { ...first, status: "done" });
  expect(pending.stopped).toBeUndefined();
  expect(pending.progress.completed).toBe(1);
  read.mockRestore();
  const other = saveProgress(loadProgress(), first);
  saveProgress(pending, start(ogura[1], "author"));
  expect(loadProgress().progress).toMatchObject({ completed: 1, lap: other.progress.lap, recordId: other.progress.recordId });
});

test("正解の保存だけ失敗した後、別タブの作者当てで同じ回の通し位置を戻さない", () => {
  const pending = firstWriteFails();
  const author = { ...start(ogura[2], "author"), status: "done" } as const;
  const elsewhere = saveProgress(loadProgress(), author);
  const write = vi.spyOn(Storage.prototype, "setItem");
  const current = refreshProgress(pending);
  expect(current.progress.completed).toBe(1);
  expect(entry(current.progress, author.item, author.mode)).toEqual(entry(elsewhere.progress, author.item, author.mode));
  expect(write).not.toHaveBeenCalled();
  saveCurrent(current, start(ogura[1], "hundred"));
  expect(write).toHaveBeenCalledTimes(1);
  const saved = loadProgress().progress;
  expect(saved.completed).toBe(1);
  expect(entry(saved, ogura[0], "hundred")?.status).toBe("helped");
  expect(entry(saved, ogura[1], "hundred")?.status).toBe("practicing");
  expect(entry(saved, author.item, author.mode)?.status).toBe("solo");
});

test("保存の復旧時に別タブで進んだ位置と新しい回を優先する", () => {
  const pending = firstWriteFails();
  let newer = loadProgress();
  for (const item of ogura) {
    newer = saveProgress(newer, { ...start(item, "hundred"), status: "done" });
    if (item.number === 5) expect(refreshProgress(pending)).toEqual(newer);
  }
  expect(refreshProgress(pending)).toEqual(newer);
  const next = saveProgress(newer, start(ogura[0], "hundred"), true);
  expect(refreshProgress(pending)).toEqual(next);
  expect(next.progress.completed).toBe(0);
});

test("書込失敗後に別タブが進捗を消して作者当てを始めたら古い通しを戻さない", () => {
  const pending = firstWriteFails();
  localStorage.removeItem(progressKey);
  const author = saveProgress(loadProgress(), start(ogura[1], "author"));
  expect(refreshProgress(pending)).toEqual(author);
  expect(loadProgress()).toEqual(author);
});

for (const alreadyOpen of [true, false]) {
  test((alreadyOpen ? "開いたままの" : "後から開いた") + "旧版タブが改訂後の通し位置を上書きしない", async () => {
    const earlier = alreadyOpen ? loadProgress() : undefined;
    const library = await import("../../shared/ogura");
    const revised = [{ ...ogura[0], revision: 2 }, ...ogura.slice(1)];
    vi.resetModules();
    vi.doMock("../../shared/ogura", () => ({ ...library, ogura: revised }));
    try {
      const current = await import("./ogura-progress");
      const done = { ...start(revised[0], "hundred"), status: "done" } as const;
      const updated = current.saveProgress(current.loadProgress(), done);
      expect(updated.progress.completed).toBe(1);
      const raw = localStorage.getItem(progressKey);
      const attempted = saveProgress(earlier ?? loadProgress(), start(ogura[0], "author"));
      expect(localStorage.getItem(progressKey)).toBe(raw);
      expect(attempted.previous).toBeUndefined();
      expect(entry(attempted.progress, ogura[0], "author")?.status).toBe("practicing");
      expect(current.loadProgress().progress.completed).toBe(1);
    } finally {
      vi.doUnmock("../../shared/ogura");
      vi.resetModules();
    }
  });
}

test("過去の記録を読み込んだ後に新しい版を保存しても、以前の版の通しを現行版に含めない", async () => {
  const original = { ...start(ogura[0], "hundred"), status: "done" } as const;
  saveProgress(loadProgress(), original);
  const library = await import("../../shared/ogura");
  const revised = [{ ...ogura[0], revision: 2 }, ...ogura.slice(1)];
  vi.resetModules();
  vi.doMock("../../shared/ogura", () => ({ ...library, ogura: revised }));
  try {
    const current = await import("./ogura-progress");
    const first = current.loadProgress();
    expect(first.progress.completed).toBe(0);
    expect(first.progress.inherited).toBe(1);
    const revisedDone = { ...start(revised[0], "hundred"), status: "done" } as const;
    current.saveProgress(first, revisedDone);
    const latest = current.loadProgress().progress;
    expect(latest).toMatchObject({ completed: 1, generation: 2 });
    expect(entry(latest, ogura[0], "hundred")?.status).toBe("helped");
    expect(entry(latest, revised[0], "hundred")?.status).toBe("helped");
    const wrongEdition = latest.edition.split(".");
    [wrongEdition[0], wrongEdition[1]] = [wrongEdition[1], wrongEdition[0]];
    const raw = JSON.stringify({ ...current.emptyProgress(), edition: wrongEdition.join(".") });
    localStorage.setItem(progressKey, raw);
    expect(current.saveProgress(current.loadProgress(), revisedDone).previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  } finally {
    vi.doUnmock("../../shared/ogura");
    vi.resetModules();
  }
});

test("未知の世代や世代と教材版が合わない値を保護する", () => {
  for (const generation of [0, 1, 2, -1, "2", null, 1.5]) {
    const raw = JSON.stringify({ ...emptyProgress(), generation });
    localStorage.setItem(progressKey, raw);
    const session = saveProgress(loadProgress(), start(ogura[0], "author"));
    expect(session.previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

function completedLap() {
  let progress = emptyProgress();
  for (const item of ogura) progress = record(progress, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(progress));
}

test("新しい回の開始だけ書き込めず、別タブが作者当てを始めても正解を次の回に残す", () => {
  completedLap();
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const pending = saveProgress(loadProgress(), first, true);
  write.mockRestore();
  expect(pending.progress.lap).toEqual(expect.any(String));
  const author = start(ogura[2], "author");
  saveProgress(loadProgress(), author);
  saveProgress(pending, { ...first, status: "done" });
  const saved = loadProgress().progress;
  expect(saved).toMatchObject({ lap: pending.progress.lap, completed: 1 });
  expect(entry(saved, author.item, author.mode)?.status).toBe("practicing");
});

test("第100番の保存失敗から次の回を始めても欠けた完了分と別タブの記録を合わせる", () => {
  let previous = emptyProgress();
  for (const item of ogura.slice(0, 99)) previous = record(previous, { ...start(item, "hundred"), status: "done" });
  localStorage.setItem(progressKey, JSON.stringify(previous));
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
  const end = saveProgress(loadProgress(), { ...start(ogura[99], "hundred"), status: "done" });
  const first = start(ogura[0], "hundred");
  const pending = saveProgress(end, first, true);
  write.mockRestore();
  saveProgress(loadProgress(), start(ogura[2], "kimari"));
  saveProgress(pending, { ...first, status: "done" });
  const saved = loadProgress().progress;
  expect(saved).toMatchObject({ lap: pending.progress.lap, completed: 1 });
  expect(entry(saved, ogura[99], "hundred")?.status).toBe("helped");
  expect(entry(saved, ogura[2], "kimari")?.status).toBe("practicing");
});

test("開始時の保存に失敗しても、別タブの進捗や別の回、削除後の再開位置を守る", () => {
  completedLap();
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const pending = saveProgress(loadProgress(), first, true);
  write.mockRestore();
  let latest = saveProgress(loadProgress(), first, true);
  for (const item of ogura) {
    latest = saveProgress(latest, { ...start(item, "hundred"), status: "done" });
    if (item.number === 3) expect(refreshProgress(pending)).toEqual(latest);
  }
  const third = saveProgress(latest, first, true);
  expect(refreshProgress(pending)).toEqual(third);
  localStorage.removeItem(progressKey);
  const reset = saveProgress(loadProgress(), first);
  expect(refreshProgress(pending)).toEqual(reset);
});

test("改訂後に書き込めなかった第1番と、別タブが移行した作者当てを両方保存する", () => {
  const previous = storeEarlierEdition(5, 1);
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
  const pending = saveProgress(saveProgress(loadProgress(), first), { ...first, status: "done" });
  write.mockRestore();
  saveProgress(loadProgress(), start(ogura[1], "author"));
  const saved = saveProgress(pending, start(ogura[1], "hundred")).progress;
  expect(saved).toMatchObject({ completed: 1, inherited: 5 });
  expect(entry(saved, previous[0], "hundred")?.status).toBe("helped");
  expect(entry(saved, ogura[0], "hundred")?.status).toBe("helped");
  expect(entry(saved, ogura[1], "author")?.status).toBe("practicing");
  expect(loadProgress().progress).toEqual(saved);
});

for (const key of [progressKey, null]) {
  test((key ? "進捗キーの削除" : "全消去") + "が通知されたら同じ値を作り直した後でも未保存の記録を戻さない", () => {
    // A record created before IDs were introduced.
    localStorage.setItem(progressKey, JSON.stringify(record(emptyProgress(), start(ogura[0], "hundred"))));
    const pending = firstWriteFails();
    expect(pending.progress.recordId).toBeUndefined();
    localStorage.removeItem(progressKey);
    // Simulate an older client with no ID that recreates the exact same bytes.
    localStorage.setItem(progressKey, pending.pausedAt!);
    const fresh = loadProgress();
    const event = new StorageEvent("storage", { key, storageArea: localStorage });
    expect(refreshProgress(pending, event)).toEqual(fresh);
  });
}

test("別キーやsessionStorageの削除で未保存の完了分を捨てない", () => {
  const pending = firstWriteFails();
  for (const init of [{ key: "another", storageArea: localStorage }, { key: null, storageArea: sessionStorage }]) {
    expect(refreshProgress(pending, new StorageEvent("storage", init))).toBe(pending);
  }
});

test("別タブの削除通知より先に同じ歌・同じ日でやり直しが済んだら、以前の正解を持ち込まない", () => {
  const pending = firstWriteFails();
  localStorage.removeItem(progressKey);
  const fresh = saveProgress(loadProgress(), start(ogura[0], "hundred"));
  const current = refreshProgress(pending);
  expect(current.progress.completed).toBe(0);
  expect(current).toEqual(fresh);
  expect(fresh.progress.lap).not.toBe(pending.progress.lap);
  expect(saveCurrent(current, start(ogura[0], "hundred"))).toEqual(fresh);
  expect(localStorage.getItem(progressKey)).toBe(fresh.previous);
});

test("同じ歌を打ち直していても、既に削除された回の別タブから正解を持ち込まない", () => {
  const first = start(ogura[0], "hundred");
  const old = saveProgress(loadProgress(), first);
  localStorage.removeItem(progressKey);
  const fresh = saveProgress(loadProgress(), first);
  const late = saveProgress(old, { ...first, status: "done" });
  expect(late).toEqual(fresh);
  expect(loadProgress().progress.completed).toBe(0);
});

for (const when of ["before", "focus", "after"]) {
  test("実際に第1番を保存してから開き直し、読込が復旧したら正解を残す " + when, () => {
    const first = start(ogura[0], "hundred");
    const previous = saveProgress(loadProgress(), first);
    expect(typeof previous.progress.lap).toBe("string");
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    let tab = saveProgress(loadProgress(), first);
    const correct = { ...first, status: "done" } as const;
    if (when === "after") tab = saveProgress(tab, correct);
    read.mockRestore();
    if (when === "focus") tab = refreshProgress(tab);
    if (when !== "after") tab = saveProgress(tab, correct);
    expect(refreshProgress(tab).progress.completed).toBe(1);
    saveProgress(tab, start(ogura[1], "hundred"));
    expect(loadProgress().progress).toMatchObject({ completed: 1, lap: previous.progress.lap });
    expect(entry(loadProgress().progress, ogura[0], "hundred")?.status).toBe("helped");
  });
}

test("従来形式で開始済みの通しを別タブで再開しても、元の回の正解を受け付ける", () => {
  const first = start(ogura[0], "hundred");
  const old = record(emptyProgress(), first);
  localStorage.setItem(progressKey, JSON.stringify(old));
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
  const tab = saveProgress(loadProgress(), first);
  write.mockRestore();
  saveProgress(loadProgress(), first);
  saveProgress(tab, { ...first, status: "done" });
  expect(loadProgress().progress.completed).toBe(1);
  expect(loadProgress().progress.lap).toBeUndefined();
});

test("初版で別の回も改訂の記録もなく100首の履歴だけがある矛盾を保護する", () => {
  completedLap();
  const raw = JSON.stringify({ ...loadProgress().progress, completed: 10, inherited: 100 });
  localStorage.setItem(progressKey, raw);
  const session = saveProgress(loadProgress(), start(ogura[1], "author"));
  expect(session.previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("初回の読込復旧後に別タブが削除して新たに開始したら、元の回の正解を入れない", () => {
  const first = start(ogura[0], "hundred");
  const started = saveProgress(loadProgress(), first);
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
  const tab = saveProgress(loadProgress(), first);
  read.mockRestore();
  const current = refreshProgress(tab);
  expect(current.progress.lap).toBe(started.progress.lap);
  localStorage.removeItem(progressKey);
  const fresh = saveProgress(loadProgress(), first);
  const late = saveProgress(current, { ...first, status: "done" });
  expect(late).toEqual(fresh);
  expect(loadProgress().progress.completed).toBe(0);
});

test("開始の書込に失敗して作者当てで初めて保存できた回を従来の回と区別する", () => {
  const first = start(ogura[0], "hundred");
  localStorage.setItem(progressKey, JSON.stringify(record(emptyProgress(), first)));
  const old = saveProgress(loadProgress(), first);
  localStorage.removeItem(progressKey);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const pending = saveProgress(loadProgress(), first);
  write.mockRestore();
  const author = saveProgress(pending, start(ogura[1], "author"));
  const raw = localStorage.getItem(progressKey);
  saveProgress(old, { ...first, status: "done" });
  expect(localStorage.getItem(progressKey)).toBe(raw);
  expect(author.progress.lap).toEqual(expect.any(String));
  const fresh = saveProgress(author, { ...first, status: "done" });
  expect(fresh.progress.completed).toBe(1);
  expect(entry(fresh.progress, ogura[1], "author")?.status).toBe("practicing");
});

test("初版の最初の回で過去の完了数により再開位置の後退を隠さない", () => {
  let progress = emptyProgress();
  for (const [index, item] of ogura.entries()) {
    const initial = start(item, "hundred");
    const started = record(progress, initial);
    if (index) for (const lap of [undefined, "a".repeat(32), "12345678-1234-4567-9123-123456789abc"]) {
      const raw = JSON.stringify({ ...started, lap, completed: index - 1, inherited: index });
      localStorage.setItem(progressKey, raw);
      const attempt = saveProgress(loadProgress(), start(ogura[1], "author"));
      expect(attempt.previous, String(index)).toBeUndefined();
      expect(localStorage.getItem(progressKey)).toBe(raw);
    }
    progress = record(progress, { ...initial, status: "done" });
  }
});

test("randomUUIDがなくても初回を保存し、完走後は別の回を開ける", () => {
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  vi.stubGlobal("crypto", { getRandomValues });
  try {
    const first = start(ogura[0], "hundred");
    const initial = saveProgress(loadProgress(), first);
    expect(initial.progress.lap).toMatch(/^[0-9a-f]{32}$/);
    expect(loadProgress()).toEqual(initial);
    completedLap();
    const next = saveProgress(loadProgress(), first, true);
    expect(next.progress.lap).toMatch(/^[0-9a-f]{32}$/);
    expect(next.progress.lap).not.toBe(initial.progress.lap);
    expect(loadProgress()).toEqual(next);
    expect(next.progress.completed).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("従来のUUIDで始まった回は識別値を変えずに続けられる", () => {
  const first = start(ogura[0], "hundred");
  const lap = "12345678-1234-4567-9123-123456789abc";
  localStorage.setItem(progressKey, JSON.stringify({ ...record(emptyProgress(), first), lap }));
  saveProgress(loadProgress(), { ...first, status: "done" });
  expect(loadProgress().progress).toMatchObject({ completed: 1, lap });
});

test("開始の書き込みだけ失敗した通しは、別タブが新たに保存した回に合流しない", () => {
  saveProgress(loadProgress(), start(ogura[1], "author"));
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const old = saveProgress(loadProgress(), first);
  write.mockRestore();
  localStorage.removeItem(progressKey);
  const fresh = saveProgress(loadProgress(), first);
  expect(saveProgress(old, { ...first, status: "done" })).toEqual(fresh);
  expect(loadProgress()).toEqual(fresh);
});

test("空の保存先に開始も正解も書けなかったら、初めて読めた通しの記録に正解を残す", () => {
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
  const pending = saveProgress(saveProgress(loadProgress(), first), { ...first, status: "done" });
  write.mockRestore();
  const fresh = saveProgress(loadProgress(), first);
  const recovered = refreshProgress(pending);
  expect(recovered.progress).toMatchObject({ completed: 1, lap: fresh.progress.lap, recordId: fresh.progress.recordId });
  saveCurrent(recovered, start(ogura[1], "hundred"));
  expect(loadProgress().progress.completed).toBe(1);
});

test("最初の書き込みだけ失敗し別タブが作者当てだけを保存したら両方を残す", () => {
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const tab = saveProgress(loadProgress(), first);
  write.mockRestore();
  saveProgress(loadProgress(), start(ogura[1], "author"));
  saveProgress(tab, { ...first, status: "done" });
  const { progress } = loadProgress();
  expect(progress.completed).toBe(1);
  expect(entry(progress, ogura[1], "author")?.status).toBe("practicing");
  expect(progress.lap).toEqual(expect.any(String));
});

test("未挑戦の歌だけが改訂された履歴と、不正な改訂前の版を区別する", () => {
  storeEarlierEdition(3, 9);
  const prior = JSON.parse(localStorage.getItem(progressKey)!).edition;
  saveProgress(loadProgress(), start(ogura[0], "author"));
  const saved = loadProgress().progress;
  expect(saved).toMatchObject({ priorEdition: prior, completed: 0, inherited: 3 });
  for (const priorEdition of [null, "", "1.2", saved.edition, prior.replace("2", "0")]) {
    const raw = JSON.stringify({ ...saved, priorEdition });
    localStorage.setItem(progressKey, raw);
    expect(saveProgress(loadProgress(), start(ogura[1], "author")).previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

test("通し開始の記録だけが欠けた保存値を、他の練習の開始で上書きしない", () => {
  const saved = saveProgress(loadProgress(), start(ogura[0], "hundred")).progress;
  for (const entries of [{}, record(emptyProgress(), start(ogura[0], "author")).entries]) {
    const raw = JSON.stringify({ ...saved, entries });
    localStorage.setItem(progressKey, raw);
    expect(saveProgress(loadProgress(), start(ogura[1], "author")).previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

test("第2番だけの改訂直後に保存できなくても別タブで作者当てを保存した後に第1番が完了する", () => {
  storeEarlierEdition(1, 2);
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const tab = saveProgress(loadProgress(), first);
  write.mockRestore();
  saveProgress(loadProgress(), start(ogura[1], "author"));
  saveProgress(tab, { ...first, status: "done" });
  const saved = loadProgress().progress;
  expect(saved.completed).toBe(1);
  expect(entry(saved, ogura[1], "author")?.status).toBe("practicing");
});

test("改訂した第1番を完了した後の再開位置が0に壊れたら、旧版の完了で見逃さない", () => {
  storeEarlierEdition(1, 1);
  const saved = saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" }).progress;
  expect(saved).toMatchObject({ completed: 1, inherited: 1 });
  const raw = JSON.stringify({ ...saved, completed: 0 });
  localStorage.setItem(progressKey, raw);
  expect(saveProgress(loadProgress(), start(ogura[1], "author")).previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("記録の識別値が壊れていたら進捗に書き込まない", () => {
  const saved = saveProgress(loadProgress(), start(ogura[0], "author")).progress;
  expect(saved.recordId).toMatch(/^[0-9a-f]{32}$/);
  for (const recordId of ["", false, 1, null, "a".repeat(31), "g".repeat(32)]) {
    const raw = JSON.stringify({ ...saved, recordId });
    localStorage.setItem(progressKey, raw);
    expect(saveProgress(loadProgress(), start(ogura[0], "hundred")).previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

test("記録全体の識別値があって通しの識別値だけが消えた場合は上書きしない", () => {
  const saved = saveProgress(loadProgress(), start(ogura[0], "hundred")).progress;
  const raw = JSON.stringify({ ...saved, lap: undefined });
  localStorage.setItem(progressKey, raw);
  expect(saveProgress(loadProgress(), start(ogura[1], "author")).previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("従来の作者当てからの回答は、削除の通知前でも新しい記録の苦手を消さない", () => {
  const first = start(ogura[0], "author");
  localStorage.setItem(progressKey, JSON.stringify(record(emptyProgress(), first)));
  const old = loadProgress();
  localStorage.removeItem(progressKey);
  const fresh = saveProgress(loadProgress(), update(first, { type: "show" }));
  saveProgress(old, { ...first, status: "done" });
  expect(loadProgress()).toEqual(fresh);
});

test("新版で第2番に到達した後の再開位置が0なら、旧版の第1番だけで受け入れない", () => {
  storeEarlierEdition(1, 2);
  const first = saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const second = saveProgress(first, start(ogura[1], "hundred"));
  expect(second.previous).toBeDefined();
  const raw = JSON.stringify({ ...JSON.parse(second.previous!), completed: 0 });
  localStorage.setItem(progressKey, raw);
  expect(saveProgress(loadProgress(), start(ogura[0], "author")).previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("改訂前にも完了済みのときは新版の同じ歌だけで旧版の欠落を補わない", () => {
  storeEarlierEdition(1, 1);
  const first = saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const missing = JSON.parse(first.previous!);
  delete missing.entries["hundred:ogura-001:2"];
  const raw = JSON.stringify(missing);
  localStorage.setItem(progressKey, raw);
  expect(saveProgress(loadProgress(), start(ogura[0], "author")).previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("現在の保存形式で未挑戦の歌の版だけが進んだ破損値は保護する", () => {
  const first = saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const data = JSON.parse(first.previous!);
  data.edition = "1.2." + data.edition.slice(4);
  const raw = JSON.stringify(data);
  localStorage.setItem(progressKey, raw);
  expect(saveProgress(loadProgress(), start(ogura[0], "author")).previous).toBeUndefined();
  expect(localStorage.getItem(progressKey)).toBe(raw);
});

test("保存した記録の検査値、識別値、日付、履歴や完了数が変化・欠落したら上書きしない", () => {
  const first = saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const raw = first.previous!;
  const stored = JSON.parse(raw);
  expect(stored.checksum).toEqual(expect.any(Number));
  expect(loadProgress()).toEqual(first);
  for (const name of Object.keys(stored)) {
    const broken = JSON.stringify({ ...stored, [name]: undefined });
    localStorage.setItem(progressKey, broken);
    expect(saveProgress(loadProgress(), start(ogura[0], "author")).previous, name).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(broken);
  }
  stored.entries["hundred:ogura-001:1"].day = "2020-01-01";
  localStorage.setItem(progressKey, JSON.stringify(stored));
  expect(loadProgress().previous).toBeUndefined();
});

test("未保存の正解より前の削除通知では、保存先が同じなら正解を捨てない", () => {
  const oldValue = saveProgress(loadProgress(), start(ogura[0], "author")).previous;
  localStorage.removeItem(progressKey);
  const pending = firstWriteFails();
  for (const key of [progressKey, null]) {
    const event = new StorageEvent("storage", { key, storageArea: localStorage, oldValue: key ? oldValue : null });
    expect(refreshProgress(pending, event)).toEqual(pending);
  }
});

test("従来の進捗でも現版にも直前版にもない未来の版なら保護する", () => {
  storeEarlierEdition(1, 1);
  const saved = record(loadProgress().progress, start(ogura[1], "author"));
  for (const [from, to] of [["hundred:ogura-001:2", "hundred:ogura-001:3"], ["author:ogura-002:1", "author:ogura-002:2"]]) {
    const raw = JSON.stringify(saved).replace(from, to);
    localStorage.setItem(progressKey, raw);
    expect(saveProgress(loadProgress(), start(ogura[2], "author")).previous, to).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

test("空の保存先への開始だけ書けず、別タブが第1番を開いたら、その回へ正解を保存する", () => {
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
  const tab = saveProgress(loadProgress(), first);
  write.mockRestore();
  const fresh = saveProgress(loadProgress(), first);
  saveProgress(tab, { ...first, status: "done" });
  expect(loadProgress().progress).toMatchObject({ completed: 1, lap: fresh.progress.lap, recordId: fresh.progress.recordId });
});

for (const usedModel of [false, true]) {
  test("読込不能の間の正解は削除通知後、最初に確認した練習中の歌へ反映する 手本=" + usedModel, () => {
    const first = start(ogura[0], "author");
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const pending = saveProgress(loadProgress(), { ...first, usedModel, status: "done" });
    const event = new StorageEvent("storage", { key: progressKey, storageArea: localStorage });
    const current = refreshProgress(pending, event);
    read.mockRestore();
    const fresh = saveProgress(loadProgress(), first);
    saveProgress(current, start(ogura[1], "author"));
    const { progress } = loadProgress();
    expect(progress.recordId).toBe(fresh.progress.recordId);
    expect(entry(progress, ogura[0], "author")).toMatchObject({ usedModel, status: usedModel ? "helped" : "solo" });
  });
}

for (const result of ["solo", "helped", "shown", "full"] as const) {
  test("未照合の回答を合流した後、別タブが他の歌を続けて保存しても残す " + result, () => {
    const first = start(ogura[0], result === "full" ? "full" : "author");
    const round = result === "shown" ? update(first, { type: "show" })
      : { ...first, status: "done" as const, usedModel: result !== "solo" };
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const pending = saveProgress(loadProgress(), round);
    read.mockRestore();
    const next = start(ogura[1], "author");
    const other = saveProgress(loadProgress(), next);
    const merged = refreshProgress(pending);
    saveProgress(other, { ...next, status: "done" });
    const reloaded = refreshProgress(merged);
    saveCurrent(reloaded, start(ogura[2], "author"));
    const { progress } = loadProgress();
    expect(entry(progress, ogura[0], first.mode)).toEqual(entry(pending.progress, ogura[0], first.mode));
    expect(entry(progress, ogura[1], "author")?.status).toBe("solo");
    expect(progress.recordId).toBe(other.progress.recordId);
  });
}

for (const mode of ["hundred", "author", "full"] as const) {
  test("初回に書けなかった正解と、翌日に別タブが同じ歌を開いた練習日を残す " + mode, () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-30T14:59:59Z"));
      const first = start(ogura[0], mode);
      const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
      const pending = saveProgress(saveProgress(loadProgress(), first), { ...first, status: "done" });
      write.mockRestore();
      vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
      saveProgress(loadProgress(), first);
      const saved = saveCurrent(refreshProgress(pending), start(ogura[1], mode));
      expect(saved.previous).toBeDefined();
      const { progress } = loadProgress();
      expect(progress.completed).toBe(mode === "hundred" ? 1 : 0);
      expect(entry(progress, ogura[0], mode)).toMatchObject({ status: first.usedModel ? "helped" : "solo", day: "2026-12-31" });
      expect(entry(progress, ogura[1], mode)?.status).toBe("practicing");
    } finally {
      vi.useRealTimers();
    }
  });
}

for (const mode of ["author", "lower", "kimari"] as const) {
  for (const [failure, when, a, b, keep] of [
    ["getItem", "同日", "solo", "shown", "A"],
    ["getItem", "翌日", "solo", "shown", "A"],
    ["setItem", "翌日", "solo", "shown", "A"],
    ["setItem", "同日", "helped", "shown", "A"],
    ["getItem", "翌日", "helped", "shown", "A"],
    ["setItem", "翌日", "helped", "shown", "A"],
    ["getItem", "同日", "shown", "solo", "B"],
    ["setItem", "同日", "shown", "solo", "B"],
    ["getItem", "翌日", "shown", "solo", "B"],
    ["getItem", "同日", "shown", "helped", "B"],
    ["setItem", "同日", "shown", "helped", "B"],
    ["setItem", "翌日", "shown", "helped", "B"],
    ["getItem", "前日", "shown", "solo", "B"],
    ["getItem", "同日", "solo", "helped", "A"],
    ["getItem", "翌日", "solo", "helped", "B"],
    ["getItem", "同日", "shown", "shown", "A"],
    ["getItem", "翌日", "shown", "shown", "B"],
  ] as const) {
    test(`${mode} 初照合でAの${a}（${failure}失敗）とBの${when}の${b}なら${keep}の結果を残す`, () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-12-30T14:59:59Z"));
        const first = start(ogura[0], mode);
        const shown = update(first, { type: "show" });
        const rounds = { solo: { ...first, status: "done" }, shown, helped: { ...shown, status: "done" } } as const;
        const prior = when === "前日" ? saveProgress(loadProgress(), rounds[b]) : undefined;
        if (prior) vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
        const blocked = vi.spyOn(Storage.prototype, failure).mockImplementation(() => { throw Error("unavailable"); });
        const pending = saveProgress(saveCurrent(loadProgress(), first), rounds[a]);
        blocked.mockRestore();
        if (when === "翌日") vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
        const other = prior ?? saveProgress(loadProgress(), { ...rounds[b] });
        const expected = {
          ...entry((keep === "A" ? pending : other).progress, first.item, mode), day: when === "同日" ? "2026-12-30" : "2026-12-31",
        };
        const merged = refreshProgress(pending);
        expect(entry(merged.progress, first.item, mode)).toEqual(expected);
        saveCurrent(merged, start(ogura[1], mode));
        const { progress } = loadProgress();
        expect(entry(progress, first.item, mode)).toEqual(expected);
        expect(selectPoems(progress, mode, { weak: true })).toEqual((keep === "A" ? a : b) === "solo" ? [] : [first.item]);
        expect(entry(progress, ogura[1], mode)?.status).toBe("practicing");
      } finally {
        vi.useRealTimers();
      }
    });
  }
}

for (const usedModel of [false, true]) {
  test("初照合後に別タブで同じ歌の答えを開いたら、開示を優先する 手本=" + usedModel, () => {
    const first = start(ogura[0], "author");
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const pending = saveProgress(loadProgress(), { ...first, usedModel, status: "done" });
    read.mockRestore();
    const other = saveProgress(loadProgress(), first);
    const merged = refreshProgress(pending);
    const shown = saveProgress(other, update(first, { type: "show" }));
    saveProgress(merged, start(ogura[1], "author"));
    const { progress } = loadProgress();
    expect(entry(progress, first.item, first.mode)).toEqual(entry(shown.progress, first.item, first.mode));
    expect(selectPoems(progress, first.mode, { weak: true })).toEqual([first.item]);
  });
}

test("通し未開始の記録に保存できなかった回答は、完走後に開いた別の回に入れない", () => {
  const initial = saveProgress(loadProgress(), start(ogura[1], "author"));
  const first = start(ogura[0], "hundred");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
  const pending = saveProgress(saveProgress(initial, first), { ...first, status: "done" });
  write.mockRestore();
  let current = initial;
  for (const item of ogura) current = saveProgress(current, { ...start(item, "hundred"), status: "done" });
  const next = saveProgress(current, first, true);
  expect(refreshProgress(pending).progress.completed).toBe(0);
  expect(saveProgress(pending, { ...first, status: "done" })).toEqual(next);
});

for (const count of [1, 100]) {
  test("初回読込失敗後に正解した練習日を保持し、" + count + "首完了の位置は変えない", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-30T14:59:59Z"));
      let previous = loadProgress();
      for (const item of ogura.slice(0, count)) previous = saveProgress(previous, { ...start(item, "hundred"), status: "done" });
      vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
      const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
      const first = start(ogura[0], "hundred");
      const done = { ...first, status: "done" } as const;
      const pending = saveProgress(loadProgress(), first);
      if (count === 100) {
        read.mockRestore();
        saveProgress(pending, done);
      } else {
        const answered = saveProgress(pending, done);
        read.mockRestore();
        const merged = refreshProgress(answered);
        saveProgress(previous, start(ogura[1], "author"));
        saveProgress(merged, start(ogura[2], "author"));
      }
      const { progress } = loadProgress();
      expect(progress).toMatchObject({ completed: count, lap: previous.progress.lap });
      expect(entry(progress, ogura[0], "hundred")?.day).toBe("2026-12-31");
    } finally { vi.useRealTimers(); }
  });
}

for (const key of [progressKey, null]) {
  test("読込不能中に遅れて届いた以前の" + (key ? "削除" : "全消去") + "では書込待ちの正解を消さない", () => {
    const first = start(ogura[0], "hundred");
    const oldValue = saveProgress(loadProgress(), first).previous;
    localStorage.removeItem(progressKey);
    const current = saveProgress(loadProgress(), first);
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("quota"); });
    const answered = saveProgress(current, { ...first, status: "done" });
    expect(answered.progress.completed).toBe(1);
    expect(loadProgress().progress.completed).toBe(0);
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const pending = refreshProgress(answered, new StorageEvent("storage", { key, oldValue: key ? oldValue : null, storageArea: localStorage }));
    read.mockRestore();
    saveProgress(pending, start(ogura[1], "hundred"));
    expect(loadProgress().progress).toMatchObject({ completed: 1, recordId: current.progress.recordId });
  });
}

for (const replaced of [false, true]) {
  test("読込不能中の全消去通知後は手本の開示だけを同じ記録に戻し、停止した正解は戻さない 入替=" + replaced, () => {
    const first = start(ogura[0], "author");
    const original = saveProgress(loadProgress(), first);
    const opened = openedProgress(original);
    if (replaced) localStorage.removeItem(progressKey);
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const uncertain = refreshProgress(original, new StorageEvent("storage", { key: null, storageArea: localStorage }));
    const shown = update(first, { type: "show" });
    const revealed = saveProgress(uncertain, shown, false, opened);
    const answered = saveProgress(revealed, { ...shown, status: "done" }, false, opened);
    expect(answered.stopped).toBe(true);
    read.mockRestore();
    const latest = saveProgress(loadProgress(), start(ogura[2], "author"));
    saveProgress(answered, start(ogura[1], "author"));
    const { progress } = loadProgress();
    expect(progress.recordId).toBe(latest.progress.recordId);
    const result = entry(progress, first.item, first.mode);
    if (replaced) expect(result).toBeUndefined();
    else expect(result).toMatchObject({ status: "practicing", usedModel: true });
    for (const item of ogura.slice(1, 3)) expect(entry(progress, item, "author")?.status).toBe("practicing");
  });
}

for (const alsoUpdated of [false, true]) {
  test("別タブの開示と再完走で元の値に戻っても、保存できなかった自力正解で上書きしない 他の更新=" + alsoUpdated, () => {
    const first = start(ogura[0], "author");
    const done = { ...first, status: "done" } as const;
    const helped = { ...done, usedModel: true };
    const original = saveProgress(loadProgress(), helped);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("unavailable"); });
    const another = { ...start(ogura[1], "author"), status: "done" } as const;
    let pending = saveProgress(saveProgress(original, done), another);
    write.mockRestore();
    let other = original;
    const events: StorageEvent[] = [];
    function elsewhere(round: ReturnType<typeof start>) {
      const oldValue = other.previous;
      other = saveProgress(other, round);
      events.push(new StorageEvent("storage", { key: progressKey, storageArea: localStorage, oldValue, newValue: other.previous }));
    }
    if (alsoUpdated) elsewhere(start(ogura[2], "author"));
    elsewhere(update(first, { type: "show" }));
    elsewhere(helped);
    if (alsoUpdated) elsewhere({ ...start(ogura[2], "author"), status: "done" });
    const latest = entry(other.progress, first.item, first.mode)!;
    const before = entry(original.progress, first.item, first.mode)!;
    expect(latest).toMatchObject({ day: before.day, status: before.status, usedModel: before.usedModel });
    expect(latest.answerId).not.toBe(before.answerId);
    for (const event of events) pending = refreshProgress(pending, event);
    saveCurrent(pending, start(ogura[3], "author"));
    const { progress } = loadProgress();
    expect(entry(progress, first.item, first.mode)).toMatchObject({ status: "helped", usedModel: true });
    expect(entry(progress, another.item, another.mode)?.status).toBe("solo");
    if (alsoUpdated) expect(entry(progress, ogura[2], "author")?.status).toBe("solo");
  });
}

test("初めて改訂した歌が新版でも完了済みなのに位置が0の従来形式を保護する", async () => {
  const library = await import("../../shared/ogura");
  const revised = [{ ...ogura[0], revision: 2 }, ...ogura.slice(1)];
  const original = record(emptyProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const old = { ...original, edition: revised.map(item => item.revision).join("."), completed: 0, inherited: 1 };
  const done = record(old, { ...start(revised[0], "hundred"), status: "done" });
  vi.resetModules();
  vi.doMock("../../shared/ogura", () => ({ ...library, ogura: revised }));
  try {
    const current = await import("./ogura-progress");
    for (const valid of [old, done]) {
      const raw = JSON.stringify(valid);
      localStorage.setItem(progressKey, raw);
      expect(current.loadProgress().previous).toBe(raw);
    }
    const broken = JSON.stringify({ ...done, completed: 0 });
    localStorage.setItem(progressKey, broken);
    const changed = current.saveProgress(current.loadProgress(), start(ogura[1], "author"));
    expect(changed.previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(broken);
  } finally {
    vi.doUnmock("../../shared/ogura");
    vi.resetModules();
  }
});

for (const another of [false, true]) {
  test("初照合前の開示と再完走が後から通知されても自力正解は残す 別の歌=" + another, () => {
    const first = start(ogura[0], "author");
    const done = { ...first, status: "done" } as const;
    const helped = { ...done, usedModel: true };
    const original = saveProgress(loadProgress(), helped);
    const reveal = saveProgress(original, update(first, { type: "show" }));
    const finished = saveProgress(reveal, { ...helped });
    if (another) saveProgress(finished, start(ogura[1], "author"));
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const answered = saveProgress(loadProgress(), done);
    read.mockRestore();
    let current = refreshProgress(answered);
    expect(entry(current.progress, first.item, first.mode)?.status).toBe("solo");
    for (const [oldValue, newValue] of [[original.previous, reveal.previous], [reveal.previous, finished.previous]]) {
      current = refreshProgress(current, new StorageEvent("storage", { key: progressKey, storageArea: localStorage, oldValue, newValue }));
    }
    saveProgress(current, start(ogura[2], "author"));
    const { progress } = loadProgress();
    expect(entry(progress, first.item, first.mode)).toMatchObject({ status: "solo", usedModel: false });
    if (another) expect(entry(progress, ogura[1], "author")?.status).toBe("practicing");
  });
}

for (const mode of ["author", "lower", "kimari"] as const) {
  test(mode + " 同日の同じ自力正解も区別し、開始や同じ確定の再処理では変えない", () => {
    const round = start(ogura[0], mode);
    const done = { ...round, status: "done" } as const;
    const first = saveProgress(loadProgress(), done);
    const before = entry(first.progress, round.item, mode)!.answerId;
    expect(before).toMatch(/^[0-9a-f]{32}$/);
    expect(saveProgress(first, done).previous).toBe(first.previous);
    expect(saveProgress(first, round).previous).toBe(first.previous);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("unavailable"); });
    const pending = saveProgress(first, update(round, { type: "show" }));
    write.mockRestore();
    const newer = saveProgress(first, { ...done });
    const next = entry(newer.progress, round.item, mode)!.answerId;
    expect(next).not.toBe(before);
    saveProgress(pending, start(ogura[1], mode));
    expect(entry(loadProgress().progress, round.item, mode)).toMatchObject({ answerId: next, status: "solo" });
  });
}

test("識別値のない過去の解答は読め、次の開示から検査値で保護される", () => {
  const first = start(ogura[0], "author");
  const before = JSON.stringify(record(emptyProgress(), { ...first, status: "done" }));
  localStorage.setItem(progressKey, before);
  expect(loadProgress().previous).toBe(before);
  const latest = saveProgress(loadProgress(), update(first, { type: "show" }));
  const result = entry(latest.progress, first.item, first.mode)!;
  expect(result.answerId).toMatch(/^[0-9a-f]{32}$/);
  expect(loadProgress().progress).toEqual(latest.progress);
  const saved = JSON.parse(latest.previous!);
  for (const broken of [
    { ...saved, checksum: undefined },
    { ...saved, entries: { "author:ogura-001:1": { ...result, answerId: "invalid" } } },
    { ...saved, entries: { "author:ogura-001:1": { ...result, answerId: undefined } } },
  ]) {
    const raw = JSON.stringify(broken);
    localStorage.setItem(progressKey, raw);
    expect(saveProgress(loadProgress(), first).previous).toBeUndefined();
    expect(localStorage.getItem(progressKey)).toBe(raw);
  }
});

for (const mode of ["hundred", "full", "lower", "author", "kimari"] as const) {
  test(mode + " 未完了で答えを開いていない歌を翌日に再開したときだけ練習日を進める", () => {
    const first = start(ogura[0], mode);
    const before = new Date("2026-12-30T14:59:59Z");
    const after = new Date("2026-12-30T15:00:00Z");
    const current = record(emptyProgress(), first, before);
    const resumed = record(current, first, after);
    expect(entry(resumed, first.item, mode)).toEqual({ ...entry(current, first.item, mode), day: "2026-12-31" });
    expect(resumed.completed).toBe(0);
    expect(record(resumed, first, before)).toBe(resumed);
    const done = record(current, { ...first, status: "done" }, before);
    expect(record(done, first, after)).toBe(done);
    if (!first.usedModel) {
      const shown = record(current, update(first, { type: "show" }), before);
      expect(record(shown, first, after)).toBe(shown);
    }
  });
}

test("開始だけ保存した第1番の翌日の再開と、前日の未保存の正解を両方残す", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-30T14:59:59Z"));
    const pending = firstWriteFails();
    vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
    const other = saveCurrent(loadProgress(), start(ogura[0], "hundred"));
    saveProgress(pending, start(ogura[1], "hundred"));
    const { progress } = loadProgress();
    expect(progress).toMatchObject({ completed: 1, recordId: other.progress.recordId, lap: other.progress.lap });
    expect(entry(progress, ogura[0], "hundred")).toMatchObject({ day: "2026-12-31", status: "helped" });
    expect(entry(progress, ogura[1], "hundred")?.status).toBe("practicing");
  } finally {
    vi.useRealTimers();
  }
});

for (const scenario of ["初回読込不能", "最初の書込不能", "別タブで3首完了"] as const) {
  test("記録を初めて確認する前に完走して新しい回を開いても、正解した100首を残す " + scenario, () => {
    const author = update(start(ogura[0], "author"), { type: "show" });
    function existing() {
      let saved = saveProgress(loadProgress(), author);
      if (scenario === "別タブで3首完了") {
        for (const item of ogura.slice(0, 3)) saved = saveProgress(saved, { ...start(item, "hundred"), status: "done" });
      }
      return saved.progress;
    }
    const original = scenario === "最初の書込不能" ? undefined : existing();
    const blocked = vi.spyOn(Storage.prototype, scenario === "最初の書込不能" ? "setItem" : "getItem")
      .mockImplementation(() => { throw Error("unavailable"); });
    let current = loadProgress();
    for (const item of ogura) current = saveProgress(current, { ...start(item, "hundred"), status: "done" });
    expect(current.progress.completed).toBe(100);
    const restarted = saveCurrent(current, start(ogura[0], "hundred"), true);
    expect(restarted.progress.completed).toBe(0);
    blocked.mockRestore();
    const prior = original ?? existing();
    const merged = refreshProgress(restarted);
    expect(merged.progress.lap).toBe(prior.lap);
    if (scenario === "別タブで3首完了") saveProgress(loadProgress(), start(ogura[2], "lower"));
    const saved = saveCurrent(refreshProgress(merged), start(ogura[1], "full"));
    expect(saved.previous).toBeDefined();
    const { progress } = loadProgress();
    expect(progress).toMatchObject({
      recordId: prior.recordId, lap: prior.lap ?? expect.any(String), completed: prior.completed, inherited: 100,
    });
    expect(entry(progress, ogura[0], "author")).toEqual(entry(prior, ogura[0], "author"));
    expect(selectPoems(progress, "author", { weak: true })).toEqual([ogura[0]]);
    if (scenario === "別タブで3首完了") expect(entry(progress, ogura[2], "lower")?.status).toBe("practicing");
    for (const item of ogura) {
      expect(entry(merged.progress, item, "hundred")).toEqual(entry(current.progress, item, "hundred"));
      expect(entry(progress, item, "hundred")).toEqual(entry(current.progress, item, "hundred"));
    }
  });
}

for (const [prior, after] of [[-1, 0], [-1, 1], [0, 1], [1, 2], [3, 4]]) {
  for (const mode of ["hundred", "full"] as const) {
    test(`初回照合後に別タブが通しを${prior < 0 ? "未開始" : prior + "首"}から${after}首まで進めても初回の100首を保持 ${mode}`, () => {
      const author = start(ogura[0], "author");
      let initial = record(emptyProgress(), update(author, { type: "show" }));
      if (prior < 0) saveProgress(loadProgress(), update(author, { type: "show" }));
      else {
        for (const item of ogura.slice(0, prior)) initial = record(initial, { ...start(item, "hundred"), status: "done" });
        localStorage.setItem(progressKey, JSON.stringify(record(initial, start(ogura[prior], "hundred"))));
      }
      const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
      let current = loadProgress();
      for (const item of ogura) current = saveProgress(current, { ...start(item, "hundred"), status: "done" });
      const first = start(ogura[0], "hundred");
      const restarted = saveCurrent(current, first, true);
      const opened = openedProgress(restarted);
      blocked.mockRestore();
      const merged = refreshProgress(restarted);
      const next = start(ogura[Math.max(0, prior)], "hundred");
      const other = saveProgress(loadProgress(), after ? { ...next, status: "done" } : next);
      const confirmed = refreshProgress(merged);
      expect(confirmed.progress.completed).toBe(after);
      expect(confirmed.progress.inherited).toBe(100);
      const saved = mode === "hundred"
        ? saveProgress(confirmed, { ...first, status: "done" }, false, opened)
        : saveProgress(confirmed, start(ogura[1], mode));
      expect(saved.previous).toBeDefined();
      const { progress } = loadProgress();
      expect(progress.completed).toBe(mode === "hundred" ? Math.max(after, 1) : after);
      expect(progress.inherited).toBe(100);
      if (other.progress.lap) expect(progress.lap).toBe(other.progress.lap);
      expect(selectPoems(progress, "author", { weak: true })).toEqual([ogura[0]]);
      for (const item of ogura) expect(entry(progress, item, "hundred")).toEqual(entry(current.progress, item, "hundred"));
    });
  }
}

for (const completed of [0, 1, 2]) {
  test("通し未開始の記録を確認後に書込不能のまま新しい回を開いたら、別タブの最初の" + completed + "首は前の回に残す", () => {
    const author = update(start(ogura[1], "author"), { type: "show" });
    const existing = saveProgress(loadProgress(), author);
    const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
    let pending = existing;
    for (const item of ogura) pending = saveProgress(pending, { ...start(item, "hundred"), status: "done" });
    expect(pending.progress.completed).toBe(100);
    const first = start(ogura[0], "hundred");
    const restarted = saveCurrent(pending, first, true);
    const opened = openedProgress(restarted);
    blocked.mockRestore();
    let other = saveCurrent(loadProgress(), first);
    for (const item of ogura.slice(0, completed)) other = saveProgress(other, { ...start(item, "hundred"), status: "done" });
    saveCurrent(other, update(start(ogura[2], "lower"), { type: "show" }));
    const refreshed = refreshProgress(restarted);
    expect(refreshed.progress).toMatchObject({ completed: 0, lap: restarted.progress.lap });
    saveProgress(refreshed, { ...first, status: "done" }, false, opened);
    const { progress } = loadProgress();
    expect(progress).toMatchObject({ completed: 1, lap: restarted.progress.lap, recordId: existing.progress.recordId });
    expect(selectPoems(progress, "hundred", { status: "helped" })).toHaveLength(100);
    expect(selectPoems(progress, "lower", { weak: true })).toEqual([ogura[2]]);
  });
}

for (const changed of [1, 2, 100]) {
  test("旧形式で完走後に第" + changed + "番を改訂し、初回照合後の別タブの開始でも第1番の正解は残る", () => {
    const older = storeEarlierEdition(100, changed);
    const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("unavailable"); });
    const first = start(ogura[0], "hundred");
    const pending = saveProgress(loadProgress(), { ...first, status: "done" });
    blocked.mockRestore();
    const merged = refreshProgress(pending);
    expect(merged.progress.completed).toBe(1);
    saveCurrent(loadProgress(), first);
    const after = refreshProgress(merged);
    expect(after.progress.completed).toBe(1);
    saveCurrent(after, start(ogura[1], "hundred"));
    const { progress } = loadProgress();
    expect(progress.completed).toBe(1);
    expect(entry(progress, ogura[0], "hundred")?.status).toBe("helped");
    expect(entry(progress, older[changed - 1], "hundred")?.status).toBe("helped");
  });
}

test("従来形式の版が歌によって上がったり下がったりする記録を上書きしない", () => {
  const revision = (a: number, b: number) => [a, b, ...ogura.slice(2).map(item => item.revision)].join(".");
  const recordBefore = record(emptyProgress(), start(ogura[2], "author"));
  for (const [edition, priorEdition] of [[revision(2, 1), revision(1, 1)], [revision(1, 1), revision(2, 1)]]) {
    const raw = JSON.stringify({ ...recordBefore, edition, priorEdition, inherited: 0 });
    localStorage.setItem(progressKey, raw);
    expect(loadProgress().previous).toBe(raw);
  }
  for (const [edition, priorEdition] of [[revision(2, 1), revision(1, 2)], [revision(1, 3), revision(2, 1)]]) {
    const raw = JSON.stringify({ ...recordBefore, edition, priorEdition, inherited: 0 });
    localStorage.setItem(progressKey, raw);
    const answered = saveProgress(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
    expect(localStorage.getItem(progressKey)).toBe(raw);
    expect(answered.previous).toBeUndefined();
    expect(answered.progress.completed).toBe(1);
  }
});
