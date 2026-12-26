// Only the publication check needs Git. A build checks the compiled course
// against the last release, even in a source archive without a .git directory.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { promptReadings, type TrainingCourse } from "../src/shared/training-course.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const release = z.strictObject({
  source: z.string().regex(/^(?:[a-f0-9]{40}|training\.json@[a-f0-9]{40} training\.csv@[a-f0-9]{40})$/),
  reason: z.string().trim().min(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  lessons: z.record(z.string(), z.number().int().positive()),
  movementOnly: z.array(z.string()).optional(),
  corrections: z.array(z.string()).optional(),
});
type Release = z.infer<typeof release>;
export const ledger = z.strictObject({ releases: z.array(release).min(1) });

export function trainingVersion(course: TrainingCourse) {
  return hash(course.flatMap(s => s.lessons.map(l => [l.id, l.revision])));
}

export function trainingSnapshot(course: TrainingCourse) {
  // Compare existing IDs in order. Only extra drills with a verified fallback
  // can be inserted without changing the prerequisites or the exam.
  const structureFor = (known?: Record<string, unknown>) => hash(course.map(({ grade, dan, branch, lessons, exam }) =>
    [grade, dan, branch, lessons.filter(l => !known || !l.resumeFallback || Object.hasOwn(known, l.id))
      .map(l => l.resumeFallback ? [l.id, l.add, l.resumeFallback] : [l.id, l.add]), exam]));
  const structure = structureFor();
  const lessons = Object.fromEntries(course.flatMap(stage => stage.lessons.map(({ id, revision, japanese, words, tip }) => {
    // Display text can change the accepted readings, even for the same CSV reading.
    // Keep pre-drill snapshots unchanged, but distinguish a drill from the
    // same characters typed without the movement cue and marked example.
    const input = hash([japanese, words.map(w =>
      [w.reading, w.guide, w.transition, promptReadings(w), ...(w.drill ? [w.drill] : [])])]);
    const caption = hash(words.map(w => w.target));
    return [id, { revision, input, caption, tip }] as const;
  })));
  return { structure, structureFor, lessons, digest: hash([structure, lessons]) };
}
type Snapshot = ReturnType<typeof trainingSnapshot>;

function checkLedger(current: Snapshot, releases: Release[]) {
  for (const entry of releases) {
    const ids = Object.keys(entry.lessons);
    const initial = !entry.source.includes("@"); // The pre-versioning commit contains only edition 1.
    const flags = [...(entry.movementOnly ?? []), ...(entry.corrections ?? [])];
    if (!ids.length || flags.some(id => !ids.includes(id)) ||
        ids.some(id => !Object.hasOwn(current.lessons, id) || (initial && entry.lessons[id] !== 1)))
      throw new Error("公開台帳の課題IDを確認してください");
  }
  for (const [id, lesson] of Object.entries(current.lessons)) {
    const saved = releases.filter(entry => Object.hasOwn(entry.lessons, id)).map(entry => entry.lessons[id]);
    // After a rollback the last served edition can be the smaller of the two.
    const valid = saved.length === 1 ? saved[0] === 1 :
      saved.length === 2 && Math.abs(saved[0] - saved[1]) === 1;
    if (!valid || saved.at(-1) !== lesson.revision)
      throw new Error(`公開台帳の ${id} には最新版とその一つ前の版だけを残してください`);
  }
  if (current.digest !== releases.at(-1)!.digest)
    throw new Error("基礎練習の教材・版・力だめしが公開台帳と一致しません");
}

export function checkTrainingRevisions(course: TrainingCourse, input: unknown) {
  checkLedger(trainingSnapshot(course), ledger.parse(input).releases);
}

// A release can cover several lessons. Retire only the superseded lessons,
// including their edit flags, and drop the group once it is empty.
export function updateLedger(history: Release[], next: Release) {
  const releases = history.flatMap(entry => {
    const lessons = Object.fromEntries(Object.entries(entry.lessons).filter(([id, revision]) =>
      !Object.hasOwn(next.lessons, id) || Math.abs(next.lessons[id] - revision) === 1));
    if (!Object.keys(lessons).length) return [];
    const kept = { ...entry, lessons };
    for (const flag of ["movementOnly", "corrections"] as const) {
      const ids = entry[flag]?.filter(id => Object.hasOwn(lessons, id));
      if (ids?.length) kept[flag] = ids;
      else delete kept[flag];
    }
    return [kept];
  });
  return { releases: [...releases, next] };
}

// Use the same comparison to propose an entry and to verify it in CI.
// The last release is the comparison point, even after a rollback.
export function proposeRelease(history: Release[], next: Snapshot, edit: Omit<Release, "digest" | "lessons">,
  load: (entry: Release) => Snapshot): Release {
  const previous = load(history.at(-1)!);
  checkLedger(previous, history);
  if (previous.structure !== next.structureFor(previous.lessons))
    throw new Error("課題ID、導入キー、級・段の順序、力だめしの変更には別の移行手順が必要です");
  const lessons: Record<string, number> = {};
  const movements = new Set(edit.movementOnly);
  const corrections = new Set(edit.corrections);
  for (const [id, lesson] of Object.entries(next.lessons)) {
    const before = previous.lessons[id];
    if (!before) {
      if (lesson.revision !== 1) throw new Error(`${id} は第1版から始めてください`);
      lessons[id] = 1;
      continue;
    }
    if (isDeepStrictEqual(before, lesson)) continue;
    const { revision, input, caption } = lesson;
    const max = Math.max(1, ...history.map(entry => entry.lessons[id] ?? 1));
    if (revision === before.revision) {
      if (input !== before.input || !corrections.delete(id))
        throw new Error(`${id} の版を進めるか、表記だけの訂正を指定してください`);
    } else if (revision === max + 1) {
      if ((input === before.input && caption === before.caption) !== movements.delete(id))
        throw new Error(`${id} の運指だけの変更の指定を確認してください`);
    } else {
      // Reissuing an earlier number is valid only for that exact published lesson.
      const prior = history.find(entry => entry.lessons[id] === revision);
      if (!prior || !isDeepStrictEqual(load(prior).lessons[id], lesson))
        throw new Error(`${id} は台帳に残るお題に戻すか、第${max + 1}版にしてください`);
    }
    lessons[id] = revision;
  }
  if (!Object.keys(lessons).length || movements.size || corrections.size)
    throw new Error("公開台帳の変更対象を確認してください");
  return release.parse({ ...edit, digest: next.digest, lessons });
}

export function checkPublication(published: Release[], releases: Release[], load: (entry: Release) => Snapshot) {
  // Replay the new groups, then verify that pruning left every other record intact.
  const latest = (entries: Release[], id: string) => entries.findLast(e => Object.hasOwn(e.lessons, id));
  let expected = published;
  for (const entry of releases) {
    const { digest, lessons, ...edit } = entry;
    const ids = Object.keys(lessons);
    const changed = ids.filter(id => latest(releases, id) === entry && latest(published, id)?.digest !== digest);
    if (!changed.length) continue;
    if (changed.length !== ids.length) throw new Error("公開台帳の同じ課題の未公開の変更を一つにまとめてください");
    const proposal = proposeRelease(expected, load(entry), edit, load);
    if (!isDeepStrictEqual(proposal, entry)) throw new Error("公開台帳と元の教材が一致しません");
    expected = updateLedger(expected, entry).releases;
  }
  if (!isDeepStrictEqual(expected, releases)) throw new Error("公開台帳の更新案と一致しません。未公開の変更をまとめてください");
}
