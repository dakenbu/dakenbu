import { afterEach, describe, expect, it, vi } from "vitest";
import definition from "../../../data/training.json";
import csv from "../../../data/training.csv?raw";
import { checkPublicReadings, compileTrainingCourse } from "../../shared/training-course";
import { physicalKey } from "../../shared/training-keyboard";
import { begin, classifyKey, lessons, position, result, stages, strike, type Run } from "./lessons";
import { makeExamDraw, makePlan } from "./plan";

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

  it("adds exactly the designated letters before each exam", () => {
    expect(begin("intro", false).groups).toEqual(["fj", "jf", "fjfj"]);
    expect(begin("home", false).target).toContain("flask");
    expect(begin("reach", false).groups.slice(0, 2)).toEqual(["fgf", "jhj"]);
    for (const [exam, keys] of Object.entries({
      test5: "asdfjkl", test4: "asdfghjkl", test3: "asdfghjkleiruocmn", test2: "abcdefghijklmnopqrstuvwxyz",
    })) {
      expect(new Set(lessons[exam].keys)).toEqual(new Set(keys));
      for (const { id, add } of lessons[exam].stage.lessons) {
        for (const key of add) expect(begin(id, false).target).toContain(key);
      }
    }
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

function play(run: Run, keys: string) {
  for (const key of keys) run = strike(run, key, run.correct + 1);
  return run;
}

describe("literal keys and Japanese words", () => {
  it("requires exact spaces and Shift forms, without counting Shift on its own", () => {
    const caps = play(begin("capital", false), "AJA");
    expect(caps.target[caps.correct]).toBe(" ");
    expect(play(caps, "b B")).toMatchObject({ correct: 5, misses: 1, reviewKey: " " });
    expect(play(begin("intro", true), "F")).toMatchObject({ correct: 0, misses: 1, reviewKey: "f" });
    expect(play(begin("math", false), "x+1y-2a=b1+2=3").misses).toBe(0);
  });
  it("uses both JIS and US without changing what is scored", () => {
    expect(physicalKey("+", "jis")).toMatchObject({ code: "Semicolon", key: ";", shift: true });
    expect(physicalKey("+", "us")).toMatchObject({ code: "Equal", key: "=", shift: true });
    expect(physicalKey("=", "jis")).toMatchObject({ code: "Minus", shift: true });
    expect(physicalKey("=", "us")).toMatchObject({ code: "Equal", shift: false });
    expect(physicalKey("P", "jis")).toMatchObject({ home: ";", finger: "右手の小指", shift: true });
    expect(physicalKey("c", "us").finger).toBe("左手の中指");
    expect(physicalKey("6", "us").finger).toBe("右手の人差し指");
    expect(physicalKey("B", "jis").finger).toBe("左手の人差し指");
  });
  it.each(["sio", "shio", "cio"])("adapts the guide to %s, with the same next word", spelling => {
    const original = begin("sounds", true);
    const after = play(original, spelling);
    expect(position(after)).toEqual({ index: 1, at: 0, word: original.groups[1] });
    expect(after).toMatchObject({ correct: spelling.length, misses: 0 });
    expect(original.groups[0]).toBe("shio");
    const complete = play(after, "kittekyoudennwahonn");
    expect(complete.correct).toBe(complete.target.length);
    expect(complete.misses).toBe(0);
  });
  it("finishes every course prompt using the guide and accepts longer spellings", () => {
    for (const lesson of Object.values(lessons)) {
      const run = begin(lesson.id, false);
      const finished = play(run, run.target);
      expect(finished.correct, lesson.id).toBe(finished.target.length);
      expect(finished.misses, lesson.id).toBe(0);
    }
    const run = play(begin("long", true), "ki-ko-hi-");
    expect(position(run).index).toBe(2);
    const alt = play(begin("sounds", false), "siokiltutekilyoudenwahonn");
    expect(alt.correct).toBe(alt.target.length);
    expect(alt.misses).toBe(0);
  });
  it("keeps shortcuts, repeat, IME and dead keys out of scoring", () => {
    const check = (event: Partial<KeyboardEvent>) => classifyKey({ key: "f", ...event } as KeyboardEvent);
    for (const event of [{ key: "Process" }, { keyCode: 229 }, { key: "Escape", isComposing: true }])
      expect(check(event)).toBe("ime");
    for (const event of [{ key: "Tab" }, { key: "Dead" }, { key: "Shift" }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }])
      expect(check(event)).toBe("ignore");
    expect(check({ key: "Escape" })).toBe("exit");
    expect(check({ key: " " })).toBe("type");
  });
});

function attempt(id: string, mistakes: number, pause = false, end = 20000) {
  let run = begin(id, false);
  for (let i = 0; i < mistakes; i++) run = strike(run, "~", 0);
  for (const key of run.target) {
    if (pause && run.correct === 20) run = { ...run, interrupted: true };
    run = strike(run, key, run.correct ? end : 0);
  }
  return result(id, run);
}

describe("optional exams", () => {
  afterEach(() => vi.restoreAllMocks());
  it.each(["test5", "test4", "test3", "test2", "test1"])("balances and varies %s", id => {
    const pool = lessons[id].keys;
    const shorter = new Set<string>();
    let previous = "";
    for (let i = 0; i < 40; i++) {
      const draw = begin(id, false).target;
      expect(draw).not.toBe(previous);
      expect(draw).not.toMatch(/(.)\1\1/);
      expect(draw).toHaveLength(40);
      expect(new Set(draw)).toEqual(new Set(pool));
      expect([...draw].filter(k => physicalKey(k, "jis").right)).toHaveLength(20);
      const counts = [...pool].map(k => [...draw].filter(x => x === k).length);
      if (id === "test4") expect(counts.sort()).toEqual([4,4,4,4,4,5,5,5,5]);
      if (id === "test5") {
        shorter.add(pool[counts.indexOf(6)]);
        expect(counts.sort()).toEqual([5,5,5,5,6,7,7]);
        if (i === 2) expect(shorter.size).toBe(3);
      }
      previous = draw;
    }
  });
  it("finishes even if repeated shuffles fail", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99999);
    const one = begin("test4", true).target;
    const two = begin("test4", true).target;
    expect(one).not.toBe(two);
    expect(two).not.toMatch(/(.)\1\1/);
    expect(two).toHaveLength(40);
  });
  it.each([["test5", 4], ["test4", 3], ["test3", 3], ["test2", 2], ["test1", 2]] as const)(
    "uses unrounded accuracy for %s, even after a pause", (id, limit) => {
      expect(attempt(id, limit, true)).toMatchObject({ passed: true, speed: null });
      expect(attempt(id, limit + 1).passed).toBe(false);
    },
  );
  it("counts correct keys strictly after the first attempt", () => {
    expect(attempt("test5", 0).speed).toBe(1.95);
    expect(attempt("test5", 1).speed).toBe(2);
    expect(attempt("test5", 0, false, 0).speed).toBeNull();
    expect(result("intro", strike(begin("intro", true), "f", 10)).speed).toBeNull();
  });
});
