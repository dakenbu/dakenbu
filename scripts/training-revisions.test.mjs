import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ledger from "../data/training-revisions.json" with { type: "json" };
import definition from "../data/training.json" with { type: "json" };
import { compileTrainingCourse } from "../src/shared/training-course.ts";
import { checkPublication, checkTrainingRevisions, proposeRelease, trainingSnapshot, trainingVersion, updateLedger } from "./training-revisions.ts";

const csv = readFileSync("data/training.csv", "utf8").replaceAll("\r\n", "\n");
const stages = compileTrainingCourse(definition, csv);
const published = ledger.releases;
const current = trainingSnapshot(stages);
const edit = { source: published.at(-1).source, reason: "改訂の試験" };
const propose = (course, options) => proposeRelease(published, trainingSnapshot(course), { ...edit, ...options }, () => current);
const change = (before, after) => compileTrainingCourse(definition, csv.replace(before, after));
const lesson = (course, id) => course.flatMap(s => s.lessons).find(l => l.id === id);
const editions = (history, id) => history.map(entry => entry.lessons[id]).filter(Boolean);

describe("publication of a practice revision", () => {
  it.each([
    ["ru,afraid,", "ru,fiddle,", /つながりません/],
    ["o,gold,", "o,olds,", /3往復/],
    ["mix,ghfj,\nmix,flag,", "mix,fgfg,\nmix,fgfa,", /3往復/],
    ["vowels,kaki,\nvowels,kiku,", "vowels,dede,\nvowels,deda,", /3往復/],
    ["alphabet,quiz,\nalphabet,wax,", "alphabet,frfr,\nalphabet,frf,", /3往復/],
    ["reach,gas,", "reach,lad,", /つながりません/],
    ["reach,flag,", "reach,glad,", /つながりません/],
    ["ty,jet,", "ty,wet,", /つながりません/],
    ["reach,lag,", "reach,bag,", /未習のキー/],
  ])("catches a broken movement with the same length as %s", (before, after, error) => {
    expect(after).toHaveLength(before.length);
    expect(() => compileTrainingCourse(definition, csv.replace(before, after))).toThrow(error);
  });

  it("accepts a valid boundary but rejects replacing an approved in-word movement without a revision", () => {
    const copy = compileTrainingCourse(definition, csv.replace("ru,afraid,", "ru,raised,"));
    const ru = copy.flatMap(stage => stage.lessons).find(lesson => lesson.id === "ru");
    expect(ru.words[0].transition).toBe("fr");
    expect(() => checkTrainingRevisions(copy, ledger)).toThrow(/公開台帳/);
  });

  it("accepts the reviewed course and permits presentation fixes", () => {
    checkTrainingRevisions(stages, ledger);
    const copy = structuredClone(stages);
    copy[0].lessons[0].title += "！";
    checkTrainingRevisions(copy, ledger);
    expect(copy[0].lessons[0].revision).toBe(1);
    expect(stages.filter(s => !s.dan).flatMap(s => s.lessons).filter(l => l.revision !== 1)).toHaveLength(14);
    expect(stages.filter(s => s.dan).flatMap(s => s.lessons).filter(l => l.revision === 2)).toHaveLength(22);
  });

  it("notices when a pair drill becomes plain text even if all keystrokes are identical", () => {
    const input = structuredClone(definition);
    const original = lesson(stages, "englishWords");
    const definitionOnly = lesson(input, original.id);
    delete definitionOnly.pairs;
    const rows = original.words.map(w => `${original.id},${w.target},\n`).join("");
    const manual = compileTrainingCourse(input, csv.replace(/^englishWords,.*\n/gm, "") + rows);
    expect(lesson(manual, original.id).words.map(w => w.guide)).toEqual(original.words.map(w => w.guide));
    expect(trainingSnapshot(manual).lessons.englishWords.input).not.toBe(current.lessons.englishWords.input);
    expect(() => checkTrainingRevisions(manual, ledger)).toThrow(/台帳/);
    expect(() => propose(manual)).toThrow(/englishWords/);
  });

  it("requires a reason for a caption correction and still detects reading changes", () => {
    const copy = change("kana,ねこ,ねこ", "kana,猫,ねこ");
    const fix = { corrections: ["kana"] };
    expect(() => propose(copy)).toThrow(/kana/);
    expect(() => propose(copy, { ...fix, reason: " " })).toThrow();
    const { releases } = updateLedger(published, propose(copy, fix));
    expect(editions(releases, "kana")).toEqual([1]);
    checkTrainingRevisions(copy, { releases });
    expect(trainingVersion(copy)).toBe(trainingVersion(stages));
    lesson(copy, "kana").words[0].reading += "か";
    expect(() => checkTrainingRevisions(copy, { releases })).toThrow();
    expect(() => propose(copy, fix)).toThrow(/kana/);
  });

  it("requires a new edition if a caption removes an accepted reading", () => {
    const copy = change("shortSeminar,明日のゼミ", "shortSeminar,あしたのゼミ");
    expect(() => propose(copy, { corrections: ["shortSeminar"] })).toThrow(/shortSeminar/);
    lesson(copy, "shortSeminar").revision++;
    expect(propose(copy).lessons).toEqual({ shortSeminar: 3 });
    expect(trainingVersion(copy)).not.toBe(trainingVersion(stages));
  });

  it("compares alternate readings per Japanese part without treating literal keys as kana", () => {
    const input = text => trainingSnapshot(change("mixedReport,図の横軸は時刻t,ずのよこじくはじこくt",
      `mixedReport,${text}と式,あしたのずAとしき`)).lessons.mixedReport.input;
    expect(input("明日の図A")).not.toEqual(input("あしたの図A"));
    expect(input("明日の図A")).toEqual(input("明日のずA"));
  });

  it("allows a new word with an identical reading to become a new edition", () => {
    const copy = change("terms,原子,げんし", "terms,原始,げんし");
    expect(() => propose(copy)).toThrow(/terms/);
    lesson(copy, "terms").revision++;
    expect(propose(copy).lessons).toEqual({ terms: 2 });
  });

  it("rejects rewriting or deleting a published entry even if the new digest matches", () => {
    const edition = (word, revision) => {
      const course = change("mix,glad,", `mix,${word},`);
      lesson(course, "mix").revision = revision;
      return trainingSnapshot(course);
    };
    const third = edition("half", 3), replacement = edition("flag", 3), fourth = edition("glad", 4);
    const load = entry => [current, third, replacement, fourth].find(s => s.digest === entry.digest);
    const history = updateLedger(published, proposeRelease(published, third, edit, load)).releases;
    checkPublication(published, history, load);
    const next = proposeRelease(history, fourth, edit, load);
    const { releases } = updateLedger(history, next);
    expect(editions(releases, "mix")).toEqual([3, 4]);
    checkPublication(history, releases, load);

    // Replay the same fourth edition in each case. The published third must survive unchanged.
    const rewritten = structuredClone(releases);
    rewritten.find(entry => entry.lessons.mix === 3).digest = replacement.digest;
    const deleted = releases.filter(entry => entry.lessons.mix !== 3);
    for (const list of [rewritten, deleted])
      expect(() => checkPublication(history, list, load)).toThrow(/公開台帳の更新案と一致しません/);
  });

  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "2", null])("rejects revision %s", revision => {
    const [first, ...rest] = definition;
    expect(() => compileTrainingCourse([{ ...first, lessons: [{ ...first.lessons[0], revision }] }, ...rest], csv)).toThrow();
  });

  it("rejects new IDs, exercise and exam changes outside the recorded editions", () => {
    for (const mutate of [
      (c) => { c[0].lessons[0].id = "new-id"; },
      (c) => { c[1].lessons.reverse(); },
      (c) => { c[1].lessons[0].add = "kd"; },
      (c) => { c[1].exam.threshold = 88; },
      (c) => { c[2].lessons[0].revision = 3; },
      (c) => { c[2].lessons[0].words.reverse(); },
    ]) {
      const copy = structuredClone(stages);
      mutate(copy);
      expect(() => checkTrainingRevisions(copy, ledger)).toThrow();
    }
  });

  it("checks revision numbers at build time even if a digest was copied", () => {
    for (const entry of published) {
      const edited = structuredClone(ledger);
      edited.releases[published.indexOf(entry)].lessons.reach = 3;
      expect(() => checkTrainingRevisions(stages, edited)).toThrow(/公開台帳/);
    }
  });

  it("retains only two consecutive editions per lesson across independent releases", () => {
    const next = change("ru,afraid,", "ru,raised,");
    lesson(next, "ru").revision = 3;
    const third = propose(next);
    const book = updateLedger(published, third);
    const load = entry => entry.digest === third.digest ? trainingSnapshot(next) : current;
    checkTrainingRevisions(next, book);
    checkPublication(published, book.releases, load);
    expect(editions(book.releases, "ru")).toEqual([2, 3]);
    expect(editions(book.releases, "reach")).toEqual([1, 2]);
    expect(editions(book.releases, "intro")).toEqual([1]);
    expect(() => checkTrainingRevisions(next, { releases: [...published, third] })).toThrow(/ru/);
    const missing = structuredClone(book);
    delete missing.releases[1].lessons.ru;
    expect(() => checkTrainingRevisions(next, missing)).toThrow(/ru/);
    const altered = structuredClone(book);
    altered.releases[1].reason = "意図しない上書き";
    expect(() => checkPublication(published, altered.releases, load)).toThrow(/公開台帳/);

    const fourth = structuredClone(stages);
    lesson(fourth, "ru").revision = 4;
    const release = proposeRelease(book.releases, trainingSnapshot(fourth), edit, load);
    const updated = updateLedger(book.releases, release);
    checkTrainingRevisions(fourth, updated);
    expect(editions(updated.releases, "ru")).toEqual([3, 4]);
    expect(editions(updated.releases, "reach")).toEqual([1, 2]);
    expect(() => proposeRelease(updated.releases, current, edit, () => trainingSnapshot(fourth))).toThrow(/ru/);
  });

  it("replaces a correction in place and drops flags and groups as their last lessons expire", () => {
    const next = structuredClone(stages);
    for (const id of ["ru", "reach"]) lesson(next, id).revision++;
    lesson(next, "kana").tip = "表記の訂正";
    const third = propose(next, { movementOnly: ["ru", "reach"], corrections: ["kana"] });
    let history = updateLedger(published, third).releases;
    for (const id of ["ru", "kana", "reach"]) {
      const previous = trainingSnapshot(next);
      lesson(next, id).tip = "ヒントを訂正";
      const entry = proposeRelease(history, trainingSnapshot(next), { ...edit, corrections: [id] }, () => previous);
      const book = updateLedger(history, entry);
      checkTrainingRevisions(next, book);
      const remaining = book.releases.find(e => e.digest === third.digest);
      if (id === "ru") expect(remaining.movementOnly).toEqual(["reach"]);
      if (id === "kana") expect(remaining.corrections).toBeUndefined();
      if (id === "reach") expect(remaining).toBeUndefined();
      history = book.releases;
    }
    expect(editions(history, "ru")).toEqual([2, 3]);
    expect(editions(history, "reach")).toEqual([2, 3]);
    expect(editions(history, "kana")).toEqual([1]);
  });

  it("verifies a push with multiple groups that changed different lessons", () => {
    const next = change("mix,glad,", "mix,half,");
    lesson(next, "mix").revision++;
    const first = propose(next);
    const history = updateLedger(published, first).releases;
    const final = structuredClone(next);
    lesson(final, "ru").revision++;
    const second = proposeRelease(history, trainingSnapshot(final), { ...edit, movementOnly: ["ru"] }, () => trainingSnapshot(next));
    const book = updateLedger(history, second);
    const snapshots = [current, trainingSnapshot(next), trainingSnapshot(final)];
    checkTrainingRevisions(final, book);
    checkPublication(published, book.releases, entry => snapshots.find(s => s.digest === entry.digest));
    expect(editions(book.releases, "mix")).toEqual([2, 3]);
    expect(editions(book.releases, "ru")).toEqual([2, 3]);
  });

  it("does not allow changes to the exam or lesson order in a new release", () => {
    for (const mutate of [c => c[1].exam.threshold++, c => c[1].lessons.reverse()]) {
      const copy = structuredClone(stages);
      mutate(copy);
      expect(() => propose(copy)).toThrow(/移行/);
    }
  });

  it("only inserts first editions with an older resume target in the same dan", () => {
    const insert = (options = {}, stage = s => s.dan === 2) => {
      const input = structuredClone(definition);
      input.find(stage).lessons.splice(1, 0, {
        id: "moreWords", title: "追加の例", resumeFallback: "englishWords", pairs: ["lo"], ...options,
      });
      return compileTrainingCourse(input, csv + "moreWords,logic,\nmoreWords,cloud,\n");
    };
    const added = insert();
    const entry = propose(added);
    expect(entry.lessons).toEqual({ moreWords: 1 });
    const book = updateLedger(published, entry);
    checkTrainingRevisions(added, book);
    checkPublication(published, book.releases, e => e.digest === entry.digest ? trainingSnapshot(added) : current);
    expect(() => propose(insert({ revision: 2 }))).toThrow(/第1版/);
    expect(() => propose(insert({ resumeFallback: undefined }))).toThrow(/移行/);
    for (const resumeFallback of ["unknown", "shortPhrases", "englishLines", "englishTerms"])
      expect(() => insert({ resumeFallback })).toThrow(/再開先/);
    expect(() => insert({ add: "#" })).toThrow(/再開先/);
    expect(() => insert({ pairs: undefined, resumeFallback: "semicolon" }, s => s.grade === 1)).toThrow(/再開先/);
    const removed = structuredClone(stages);
    removed.find(s => s.dan === 1).lessons.splice(1, 1);
    expect(() => propose(removed)).toThrow(/移行/);
  });

  it("only allows a same-input bump with a recorded change of movement", () => {
    const copy = structuredClone(stages);
    const reach = lesson(copy, "reach");
    reach.revision++;
    reach.tip = "運指の変更例";
    expect(() => propose(copy)).toThrow(/運指/);
    expect(propose(copy, { movementOnly: ["reach"] }).lessons).toEqual({ reach: 3 });
  });

  it("requires an exact rollback and compares any later change with the edition just served", () => {
    const next = change("mix,glad,", "mix,half,");
    lesson(next, "mix").revision = 3;
    const release = propose(next);
    const history = updateLedger(published, release).releases;
    const load = entry => entry.digest === release.digest ? trainingSnapshot(next) : current;
    const restored = proposeRelease(history, current, edit, load);
    expect(restored.lessons).toEqual({ mix: 2 });
    const rolledBack = updateLedger(history, restored).releases;
    checkTrainingRevisions(stages, { releases: rolledBack });
    checkPublication(history, rolledBack, load);
    expect(editions(rolledBack, "mix")).toEqual([3, 2]);
    const after = (course, options) => proposeRelease(rolledBack, trainingSnapshot(course), { ...edit, ...options }, load);
    for (const revision of [1, 2, 3, 5]) {
      const wrong = change("mix,glad,", "mix,flag,");
      lesson(wrong, "mix").revision = revision;
      expect(() => after(wrong)).toThrow(/mix/);
    }
    const moved = structuredClone(stages);
    lesson(moved, "mix").revision = 4;
    expect(() => after(moved)).toThrow(/運指/);
    const fourth = after(moved, { movementOnly: ["mix"] });
    expect(fourth.lessons).toEqual({ mix: 4 });
    expect(editions(updateLedger(rolledBack, fourth).releases, "mix")).toEqual([3, 4]);
  });

  it("checks an edit combining an edition and a caption and rejects a false list of lessons", () => {
    const copy = change("kana,ねこ,ねこ", "kana,猫,ねこ");
    lesson(copy, "reach").tip += "。";
    expect(() => propose(copy, { corrections: ["kana"] })).toThrow(/reach/);
    const fix = propose(copy, { corrections: ["reach", "kana"] });
    expect(fix.lessons).toEqual({ reach: 2, kana: 1 });
    lesson(copy, "mix").words.reverse();
    lesson(copy, "mix").revision++;
    const entry = propose(copy, { corrections: ["reach", "kana"] });
    const load = r => r.digest === entry.digest ? trainingSnapshot(copy) : current;
    checkPublication(published, updateLedger(published, entry).releases, load);
    const fake = { ...entry, lessons: { mix: 3 } };
    expect(() => checkPublication(published, updateLedger(published, fake).releases, load)).toThrow(/公開台帳/);
  });

  it("counts at most one change per lesson since the last publication, even if undone", () => {
    const next = change("mix,glad,", "mix,half,");
    lesson(next, "mix").revision++;
    const draft = propose(next);
    const load = entry => entry === draft ? trainingSnapshot(next) : current;
    const history = updateLedger(published, draft).releases;
    const back = proposeRelease(history, current, edit, load);
    expect(() => checkPublication(published, updateLedger(history, back).releases, load)).toThrow(/未公開/);
  });
});

it("compiles a movement-only edition of a key lesson based on its original one-trip prompts", () => {
  const original = csv.replace(/^(?:reach,[^\n]*\n)+/m, "reach,fgf,\nreach,jhj,\nreach,fgfjhj,\nreach,jhjfgf,\n");
  // Edition 2 must keep the two round trips. Edition 3 may follow a rollback.
  expect(() => compileTrainingCourse(definition, original)).toThrow(/2往復/);
  const changed = structuredClone(definition);
  const lesson = changed.flatMap(s => s.lessons).find(l => l.id === "reach");
  lesson.revision = 3;
  lesson.tip = "初版と同じお題で指の動きを変える";
  const edited = compileTrainingCourse(changed, original);
  const reach = edited.flatMap(s => s.lessons).find(l => l.id === "reach");
  expect(reach.pairedDrills).toBe(false);
  const prior = structuredClone(edited);
  prior[2].lessons[0].revision = 1;
  const restored = { ...edit, lessons: { reach: 1 }, digest: trainingSnapshot(prior).digest };
  const release = proposeRelease(updateLedger(published, restored).releases, trainingSnapshot(edited), { ...edit, movementOnly: ["reach"] },
    () => trainingSnapshot(prior));
  expect(release.lessons).toEqual({ reach: 3 });
  expect(() => compileTrainingCourse(changed, csv.replace("reach,gas,", "reach,lad,"))).toThrow(/つながりません/);
});
