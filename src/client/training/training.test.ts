import { describe, expect, it } from "vitest";
import definition from "../../../data/training.json";
import csv from "../../../data/training.csv?raw";
import { checkPublicReadings, compileTrainingCourse } from "../../shared/training-course";
import { makeExamDraw, makePlan } from "./plan";

const stages = compileTrainingCourse(definition, csv);
const { activities: lessons } = makePlan(stages);

describe("the training course format", () => {
  it("creates a new grade, exam and links just by inserting data", () => {
    const grade = Math.max(...stages.map(s => s.grade ?? 0)) + 1;
    const extra = { grade, title: "練習用", note: "説明", lessons: [{ id: "sample", title: "例" }],
      exam: { id: "check", length: 12, threshold: 82, keys: "fj" } };
    const plan = makePlan(compileTrainingCourse([definition[0], extra, ...definition.slice(1)], csv + "sample,fjjf,\n"));
    expect(plan.activities.intro.next).toBe("sample");
    expect(plan.activities.check.next).toBe(stages[1].lessons[0].id);
    expect(plan.activities.sample.finalExam).toBe("check");
    expect(plan.ranked.at(-1)?.title).toBe(`${grade}級の力だめし`);
    expect(plan.activities.check.exam?.threshold).toBe(82);
    expect(makeExamDraw()(plan.activities.check.exam!).join("")).toHaveLength(12);
  });

  it("follows the configured order and offers the optional branch", () => {
    const path = definition.flatMap(s => s.lessons.map(l => l.id));
    path.forEach((id, i) => expect(lessons[id].next).toBe(path[i + 1]));
    expect(lessons.test5.next).toBe("reach");
    expect(lessons.test4.next).toBe("ei");
    expect(lessons.alphabet.alternative).toBe("semicolon");
    expect(lessons.test2.alternative).toBe("semicolon");
  });

  it("rejects duplicate, orphaned, empty, untaught and malformed entries", () => {
    for (const line of ["intro,F,", "middle,g,", "test4,j,", "unknown,f,", "ring,a,b", "intro,f ,", 'intro,"f,']) {
      expect(() => compileTrainingCourse(definition, csv + line)).toThrow(/training.csv/);
    }
    expect(() => compileTrainingCourse([...definition, definition[0]], csv)).toThrow(/重複/);
    expect(() => compileTrainingCourse(definition, csv.replace(/^ei,.*\n/gm, ""))).toThrow(/ei/);
    expect(() => compileTrainingCourse(definition, csv.replace("semicolon,l;l", "semicolon,-"))).toThrow(/未習/);
    expect(() => compileTrainingCourse(definition, csv.replace("ねこ,ねこ", "ねこ,ねーこ"))).toThrow(/未習/);
    expect(() => checkPublicReadings(stages, "subject", [{ id: "id-42", reading: "ねこ1" }])).toThrow(/subject.*id-42.*1/);
  });

  it("preserves quoted whitespace, case and commas and rejects unclosed quotes", () => {
    const sample = [{ title: "空白", note: "練習", lessons: [{ id: "a", title: "例", add: " A," }] }];
    const header = "lesson_id,target,reading\r\n";
    const source = header + 'a," ",\r\na," A ",\r\na,",",\r\n';
    const course = compileTrainingCourse(sample, source);
    expect(course[0].lessons[0].words.map(row => row.target)).toEqual([" ", " A ", ","]);
    expect(() => compileTrainingCourse(sample, header + 'a," ,')).toThrow(/training.csv:2/);
  });
});
