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
  it("accepts the reviewed course and permits presentation fixes", () => {
    checkTrainingRevisions(stages, ledger);
    const copy = structuredClone(stages);
    copy[0].lessons[0].title += "！";
    checkTrainingRevisions(copy, ledger);
    expect(copy[0].lessons[0].revision).toBe(1);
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

  it("allows a new word with an identical reading to become a new edition", () => {
    const copy = change("terms,原子,げんし", "terms,原始,げんし");
    expect(() => propose(copy)).toThrow(/terms/);
    lesson(copy, "terms").revision++;
    expect(propose(copy).lessons).toEqual({ terms: 2 });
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
});
