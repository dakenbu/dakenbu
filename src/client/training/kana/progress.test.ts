import { describe, expect, it } from "vitest";
import course from "virtual:kana-training";
import type { Course, KanaTask } from "../../../shared/kana-training";
import {
  applyChange, entryChanged, frontier, initialProgress, parseProgress, remaining, resumeTask, selectable, storageKey, updated, updates,
  type Entry, type Progress, type Stamp,
} from "./progress";

const trial = course[0].lessons[0];
const [middle, ring] = course[1].lessons;
const five = course[1].exam!;
const retry = (task: KanaTask): Entry => ({ task, from: "retry" });
const finish = (p: Progress, task: KanaTask, stamp?: Stamp, misses = 0) =>
  applyChange(course, p, { type: "finish", entry: retry(task), misses, stamp });
const fresh = () => finish(initialProgress(), trial);
const start = (p: Progress, entry: Entry) => applyChange(course, p, { type: "start", entry });
const end = (p: Progress, entry: Entry, misses = 1) => applyChange(course, p, { type: "finish", entry, misses });

describe("進級と復習の入口", () => {
  it("未解放の課題に戻らず、試験だけでも進み、合格で練習済みの印を付けない", () => {
    let p = initialProgress();
    p.resume = five.id;
    expect(resumeTask(course, p)).toBe(trial);
    expect(selectable(course, p, retry(five))).toBe(false);
    p = finish(p, trial, undefined, 9);
    expect(resumeTask(course, p)).toBe(middle);
    for (const grade of course.slice(1)) {
      const exam = grade.exam!;
      expect(frontier(course, p)).toBe(exam.stage);
      expect(selectable(course, p, { task: exam, from: "exam" })).toBe(true);
      if (course[exam.stage + 1]) expect(selectable(course, p, retry(course[exam.stage + 1].exam!))).toBe(false);
      p = finish(p, exam);
      expect(resumeTask(course, p)).toBe(exam);
      p = finish(p, exam, "solo");
      expect(resumeTask(course, p)).toBe(course[exam.stage + 1]?.lessons[0]);
    }
    expect(Object.keys(p.completed)).toEqual(["jk-trial"]);
    expect(resumeTask(course, p)).toBeUndefined();
    expect(frontier(course, p)).toBe(11);
  });

  it.each([["solo", "guided"], ["guided", "solo"]] as const)("先に %s、次に %s、再挑戦に失敗しても両方を残す", (first, second) => {
    let p = finish(fresh(), five, first);
    const resume = p.resume;
    for (const stamp of [second, first, undefined]) p = finish(p, five, stamp);
    expect(p.exams[five.id]).toEqual([first, second]);
    p = finish(finish(start(p, retry(trial)), trial), middle);
    expect(p.resume).toBe(resume);
    expect(frontier(course, p)).toBe(2);
    for (const id of [null, "jk-absent", five.id, trial.id, course[3].exam!.id]) {
      expect(resumeTask(course, { ...p, resume: id })).toBe(course[2].lessons[0]);
    }
  });

  it("一覧からの復習・結果からの再挑戦・同じ課題の続きからを区別する", () => {
    const done = finish(fresh(), middle);
    expect(done.resume).toBe(ring.id);
    const repeat = start(done, retry(middle));
    expect(repeat.resume).toBe(middle.id);
    expect(resumeTask(course, repeat)).toBe(middle);
    expect(selectable(course, repeat, { from: "new", task: middle })).toBe(false);
    expect(selectable(course, repeat, { from: "resume", task: middle })).toBe(true);
    for (const from of ["review", "repeatReview"] as const) {
      const entry = { from, task: middle };
      expect(selectable(course, done, entry)).toBe(true);
      expect(start(done, entry).resume).toBe(ring.id);
      expect(end(done, entry).resume).toBe(ring.id);
    }
    const failed = finish(done, five);
    const entry: Entry = { from: "mistake", task: ring };
    expect(end(start(failed, entry), entry).resume).toBe(five.id);
    expect(finish(done, course[1].lessons.at(-1)!).resume).toBe(five.id);
  });
});

describe("更新案内と完了した版", () => {
  function revise(revision: number): Course {
    const c = structuredClone(course);
    c[1].lessons.forEach(l => { l.revision = revision; });
    return c;
  }
  const v2 = revise(2), v3 = revise(3);
  const a = v2[1].lessons[0], b = v2[1].lessons[1], a3 = v3[1].lessons[0];
  const base = finish(finish(fresh(), middle), ring);
  it("再開先の往復と、設定だけの変更や同じ課題を始め直す操作を区別する", () => {
    const before = fresh();
    const resume: Entry = { task: middle, from: "resume" };
    const other = start(before, { from: "new", task: ring });
    const after = start(other, resume);
    expect(entryChanged(course, resume, before, after)).toBe(true);
    expect(entryChanged(course, { task: middle, from: "new" }, before, after)).toBe(false);
    const changed = applyChange(course, before, { type: "settings", patch: { guide: false } });
    expect(entryChanged(course, resume, before, start(changed, resume))).toBe(false);
    expect(parseProgress(JSON.stringify(after))).toEqual(after);
  });

  it("完了版の往復を検知する。後続や別の行の変更とミス数は関係ない", () => {
    const row: Entry = { from: "updates", task: b, targets: [a, b] };
    const before = finish(base, a);
    const restored = finish(finish(before, middle), a);
    expect(entryChanged(v2, { from: "repeatReview", task: a }, before, restored)).toBe(true);
    expect(entryChanged(v2, row, before, restored)).toBe(false);
    expect(entryChanged(v2, { ...row, from: "notice" }, before, restored)).toBe(true);
    expect(entryChanged(v2, { ...row, from: "remaining" }, before, restored)).toBe(true);
    expect(entryChanged(v2, { ...row, from: "notice", task: a }, base, finish(finish(base, b), ring))).toBe(false);
    expect(entryChanged(v2, row, base, finish(base, ring, undefined, 6))).toBe(false);
    expect(entryChanged(v2, row, base, finish(finish(base, b), ring))).toBe(true);
    expect(parseProgress(JSON.stringify(restored))).toEqual(restored);
    for (const p of [{ resumeEpoch: -1 }, { editionEpoch: { [a.id]: 1.5 } },
      { updateBounds: { [a.id]: { 0: 1 } } }, { noticeBounds: { [b.id]: { 2: 0.5 } } }])
      expect(() => parseProgress(JSON.stringify({ ...base, ...p }))).toThrow();
  });

  it("案内を閉じた第3版の前の課題を第2版で完了しても、先頭が変わらなければ開始できる", () => {
    const b3 = v3[1].lessons[1];
    const notice: Entry = { task: b3, from: "notice", targets: [b3] };
    const hidden = applyChange(v3, base, { type: "dismiss", tasks: [a3] });
    const newer = finish(hidden, a);
    expect(selectable(v3, newer, notice)).toBe(true);
    expect(entryChanged(v3, notice, hidden, newer)).toBe(false);
    const shown = finish(base, a3);
    expect(entryChanged(v3, notice, shown, finish(shown, a))).toBe(true);
    expect(entryChanged(v3, notice, shown, finish(finish(shown, a), a3))).toBe(true);
    const older = finish(fresh(), ring);
    const firstDone = applyChange(v3, finish(older, middle), { type: "dismiss", tasks: [a3] });
    expect(entryChanged(v3, notice, older, firstDone)).toBe(true);
  });

  it("案内の対象外のまま版を完了したり、古い版の間を往復したりしても入口は保つ", () => {
    const notice: Entry = { from: "notice", task: b, targets: [b] };
    const hidden = applyChange(v2, base, { type: "dismiss", tasks: [a] });
    const done = finish(hidden, a);
    expect(done.dismissed).toEqual({});
    expect(entryChanged(v2, notice, hidden, done)).toBe(false);
    expect(entryChanged(v2, notice, hidden, finish(done, middle))).toBe(true);
    const pending: Entry = { from: "updates", task: a3, targets: [a3] };
    const stillOlder = finish(finish(base, a), middle);
    expect(entryChanged(v3, pending, base, stillOlder)).toBe(false);
    const invalid = finish(finish(finish(base, a3), a), middle);
    expect(entryChanged(v3, pending, base, invalid)).toBe(true);
  });

  it("完了と非表示の組み合わせで、選んだ入口が途中でも無効になった場合だけ選び直す", () => {
    const moves = [middle, a, a3].map(task => (p: Progress) => finish(p, task));
    for (const t of [a, a3]) moves.push(p => applyChange(course, p, { type: "dismiss", tasks: [t] }));
    for (const lessons of [v2, v3]) {
      const [first, second] = lessons[1].lessons;
      const rows: Entry[] = [
        { from: "notice", task: second, targets: [second] },
        { from: "notice", task: first, targets: [first, second] },
        { from: "updates", task: first, targets: [first, second] },
        { from: "remaining", task: second, targets: [first, second] },
        { from: "review", task: first }, { from: "repeatReview", task: first },
      ];
      for (const before of [base, finish(fresh(), ring), ...moves.map(m => m(base))]) {
        for (const row of rows.filter(e => selectable(lessons, before, e))) {
          for (const one of moves) for (const two of moves) for (const three of moves) {
            const p = one(before), q = two(p), final = three(q);
            const lost = [p, q, final].some(state => !selectable(lessons, state, row));
            const trace = [before, p, q, final].map(s => [s.completed[first.id]?.revision, s.dismissed[first.id]]);
            expect(entryChanged(lessons, row, before, final) || !selectable(lessons, final, row),
              JSON.stringify([row.from, row.task.id, first.revision, trace])).toBe(lost);
          }
        }
      }
    }
  });

  it("復習しても対象のままの版の変更と、一度対象外になった版の往復を区別する", () => {
    const review: Entry = { task: a, from: "review" };
    const before = finish(base, a);
    expect(entryChanged(v2, review, before, finish(before, a3))).toBe(false);
    expect(entryChanged(v2, review, before, finish(finish(before, middle), a))).toBe(true);
    expect(entryChanged(v3, { task: a3, from: "updates", targets: [a3] }, base, before)).toBe(false);
  });

  it("更新案内は開始前に新たな先頭を確かめ、開始後だけ対象を絞り込む", () => {
    const first = finish(base, a);
    const request: Entry = { from: "notice", task: b, targets: [b] };
    expect(selectable(v2, first, request)).toBe(true);
    const updated = finish(first, middle);
    expect(selectable(v2, updated, request)).toBe(false);
    expect(selectable(v2, updated, { ...request, from: "updates" })).toBe(true);
    expect(remaining(request, finish(updated, b))).toBeUndefined();
  });

  it("一覧の途中から復習しても、未完の対象の先頭に戻る", () => {
    const entry: Entry = { task: b, from: "updates", targets: [a, b] };
    expect(selectable(v2, base, entry)).toBe(true);
    const after = end(base, entry);
    expect(remaining(entry, after)).toEqual({ task: a, from: "remaining", targets: [a] });
    expect(after.resume).toBe(base.resume);
  });
  it("ほかのタブで新版と旧版が相次いで完了しても、未完の対象をもう一度照合する", () => {
    const c = v2[1].lessons[2];
    const entry: Entry = { task: a, from: "updates", targets: [a, b, c] };
    const after = end(finish(base, course[1].lessons[2]), entry);
    const elsewhere = finish(after, b);
    const next = remaining(entry, elsewhere)!;
    expect(next.task).toBe(c);
    expect(selectable(v2, elsewhere, next)).toBe(true);
    const late = finish(elsewhere, ring);
    expect(selectable(v2, late, next)).toBe(false);
    expect(remaining(entry, late)?.task).toBe(b);
  });
  it("古いタブで閉じても新しい版を再表示せず、完了済みの指定は残さない", () => {
    const dismiss = (p: Progress, tasks: typeof a[]) => applyChange(v3, p, { type: "dismiss", tasks });
    expect(updates(v2, base)).toEqual([a, b]);
    let p = dismiss(base, [a]);
    expect(updates(v2, p, true)).toEqual([b]);
    expect(updates(v3, p, true)).toHaveLength(2);
    p = dismiss(dismiss(p, [a3]), [a]);
    expect(p.dismissed[a.id]).toBe(3);
    p = end(p, { task: a, from: "review" });
    expect(updates(v3, p, true)).toEqual([v3[1].lessons[1]]);
    expect(updates(v3, p)).toHaveLength(2);
    p = end(p, { task: a3, from: "review" });
    expect(dismiss(p, [a]).dismissed).toEqual({});
    expect(p.resume).toBe(base.resume);
  });

  it("最初に選んだ範囲でのみ連続復習し、もう一度は現在の完了版だけを選べる", () => {
    const series: Entry = { from: "notice", task: a, targets: [a, b] };
    expect(selectable(v2, base, series)).toBe(true);
    const p = end(base, series, 5);
    expect(selectable(v2, p, series)).toBe(false);
    expect(remaining(series, p)?.task).toBe(b);
    const repeat: Entry = { from: "repeatReview", task: a };
    expect(selectable(v2, p, repeat)).toBe(true);
    expect(remaining(repeat, p)).toBeUndefined();
    expect(remaining(series, finish(p, b))).toBeUndefined();
    const latest = finish(p, middle, undefined, 6);
    expect(latest.completed[a.id]).toEqual({ revision: 1, misses: 6 });
    expect(selectable(v2, latest, repeat)).toBe(false);
    expect(updated(latest, a)).toBe(true);
    expect(updates(v2, initialProgress())).toEqual([]);
    expect(selectable(v2, base, { from: "review", task: a })).toBe(false);
  });

  it("保存先と書式を分離し、解釈できない記録を空として扱わない", () => {
    expect(storageKey()).toBe("dakenbu_training_jis_kana_v1");
    expect(storageKey("abc")).toBe(storageKey() + ":abc");
    expect(parseProgress(null)).toEqual(initialProgress());
    const p = finish(base, five, "guided");
    expect(parseProgress(JSON.stringify(p))).toEqual(p);
    for (const corrupt of ["", "null", "{}", "false",
      ...[{ generation: -1 }, { generation: null }, { completed: [] }, { guide: "yes" }, { cheer: 0 },
        { exams: { [five.id]: ["solo", "solo"] } }, { dismissed: { [trial.id]: 0 } },
        { completed: { [trial.id]: { revision: 1, misses: -1 } } }].map(x => JSON.stringify({ ...p, ...x })),
    ]) expect(() => parseProgress(corrupt)).toThrow();
  });
});
