import { afterEach, describe, expect, it, vi } from "vitest";
import definition from "../../../data/training.json";
import csv from "../../../data/training.csv?raw";
import { checkPublicReadings, compileTrainingCourse } from "../../shared/training-course";
import { physicalKey } from "../../shared/training-keyboard";
import { begin, classifyKey, layoutFromShortcut, lessons, position, result, stages, strike, type Run } from "./lessons";
import { makeExamDraw, makePlan } from "./plan";
import { bestPass, finish, fresh, readProgress, saveProgress, lockedBy, nextStep } from "./progress";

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
    expect(makeExamDraw()(plan.activities.check.exam!).groups.join("")).toHaveLength(12);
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

describe("finger movements in grades 4 to 2", () => {
  const practice = stages.filter(s => [4, 3, 2].includes(s.grade ?? 0)).flatMap(s => s.lessons);

  it.each(["jis", "us"] as const)("connects every drill to the intended movement on %s", layout => {
    const joins: string[] = [];
    let inside = 0, total = 0, prompts = 0;
    for (const { id, add, words, tip, revision } of practice) {
      const { groups, target } = begin(id, false);
      expect(revision).toBe(2);
      expect(tip, id).toBeTruthy();
      total += target.length;
      prompts += groups.length;
      expect(target, id).not.toMatch(/([a-z])([a-z])\1\2\1\2\1/);
      for (const key of add) {
        const anchor = key === "p" ? "l" : physicalKey(key, layout).home;
        const drill = anchor + key + anchor + key + anchor;
        const indexes = groups.flatMap((word, i) => word === drill ? [i] : []);
        expect(indexes).toHaveLength(2);
        expect(groups.findIndex(word => word.includes(key))).toBe(indexes[0]);
        for (const i of indexes) {
          const term = groups[i + 1];
          if (term.includes(anchor + key) || term.includes(key + anchor)) inside++;
          else {
            const j = term.startsWith(key) ? i : i + 1;
            const pair = groups[j].at(-1)! + groups[j + 1][0];
            expect(pair).toBe(j === i ? anchor + key : key + anchor);
            expect(words[j].transition).toBe(pair);
            joins.push(groups[j] + "→" + groups[j + 1]);
          }
        }
      }
    }
    expect([practice.length, prompts, total, inside]).toEqual([14, 124, 558, 25]);
    expect(joins).toEqual(["fgfgf→gas", "lag→flag", "jhjhj→had", "ash→jhjfgf", "dcdcd→code",
      "disc→disk", "jmjmj→milk", "cream→jar", "jyjyj→yes", "toy→jet", "mix→salt", "fvfvf→vase", "csv→file"]);
    expect(practice.flatMap(l => l.words).filter(w => w.transition)).toHaveLength(13);
    expect(begin("p", false).target).not.toContain(";");
  });

  it("practises both directions inside afraid, airfare, fuji and kaiju", () => {
    expect(begin("ru", true).groups).toEqual([
      "frfrf", "afraid", "frfrf", "airfare", "jujuj", "fuji", "jujuj", "kaiju", "rufj", "surf",
    ]);
    const atEnd = play(begin("reach", true), "fgfgfgasfgfgflag");
    expect(position(atEnd)).toEqual({ index: 4, word: "flag", at: 0 });
    expect(position(play(atEnd, " "))).toEqual(position(atEnd));
    expect(position(play(atEnd, "f")).at).toBe(1);
  });

  it.each([true, false])("keeps the second jujuj after fuji distinct from the first (guide %s)", guided => {
    const run = begin("ru", guided);
    expect(run.groups.slice(4, 7)).toEqual(["jujuj", "fuji", "jujuj"]);
    const again = play(run, run.groups.slice(0, 6).join(""));
    expect(position(again)).toEqual({ index: 6, word: "jujuj", at: 0 });
    const missed = play(again, "u");
    expect(missed.misses).toBe(1);
    expect(position(missed)).toEqual(position(again));
    expect(position(play(missed, "jujuj"))).toMatchObject({ index: 7, at: 0 });
  });

  it("combines the two reaches after practising them separately", () => {
    for (const [id, combined] of Object.entries({
      reach: "jhjfgf", ei: "eidk", ru: "rufj", mn: "jmjnj",
      qw: "qwas", ty: "tyfj", zx: "zxas", vb: "fvfbf",
    })) {
      expect(begin(id, false).groups, id).toContain(combined);
    }
    expect(begin("mix", false).groups[0]).toBe("ghfj");
  });

  it("reviews all five vowels after K and all 26 letters in words", () => {
    const words = begin("vowels", false).groups.slice(1);
    for (const vowel of "aiueo") expect(words.some(word => word.includes("k" + vowel))).toBe(true);
    expect(new Set(begin("alphabet", false).target)).toEqual(new Set("abcdefghijklmnopqrstuvwxyz"));
  });
});

function play(run: Run, keys: string) {
  for (const key of keys) run = strike(run, key, run.correct + 1);
  return run;
}

describe("literal keys and Japanese words", () => {
  it("accepts another reading in a Japanese lesson without changing the next target", () => {
    const terms = [
      { target: "明日", reading: "あす", guide: "asu" },
      { target: "猫", reading: "ねこ", guide: "neko" },
    ];
    const start = { ...begin("intro", true), terms, groups: ["asu", "neko"], target: "asuneko" };
    expect(play(start, "m")).toMatchObject({ misses: 1, correct: 0 });
    expect(play(start, "ash")).toMatchObject({ activeReading: "あした", misses: 0 });
    expect(play(start, "ashitaneko")).toMatchObject({ misses: 0, correct: 10, target: "ashitaneko" });
    expect(play(start, "asuneko")).toMatchObject({ misses: 0, correct: 7, target: "asuneko" });
  });

  it("requires exact spaces and Shift forms", () => {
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
  it("chooses a layout only for a plain Shift+2 with the corresponding symbol", () => {
    const pick = (override: Partial<KeyboardEvent>) => layoutFromShortcut({
      code: "Digit2", key: "@", shiftKey: true, ...override,
    } as KeyboardEvent);
    expect(pick({})).toBe("us");
    expect(pick({ key: '"' })).toBe("jis");
    for (const other of [{ code: "Quote" }, { code: "Numpad2" }, { shiftKey: false }, { key: "2" },
      { metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true },
      { isComposing: true }, { keyCode: 229 }]) expect(pick(other)).toBeUndefined();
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
  it("allows only unmodified Escape in a paused exercise", () => {
    const paused = (event: Partial<KeyboardEvent>) => classifyKey(event as KeyboardEvent, true);
    expect(paused({ key: "Escape" })).toBe("exit");
    for (const event of [{ key: "f" }, { key: " " }, { key: "Escape", repeat: true },
      { key: "Escape", isComposing: true }, { key: "Escape", ctrlKey: true }]) {
      expect(paused(event)).toBe("ignore");
    }
  });
  it.each(["ShiftLeft", "ShiftRight"])("ignores %s alone and classifies Shift+F as typing", code => {
    expect(classifyKey({ code, key: "Shift", shiftKey: true } as KeyboardEvent)).toBe("ignore");
    expect(classifyKey({ code: "KeyF", key: "F", shiftKey: true } as KeyboardEvent)).toBe("type");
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
  it("rotates the alternating draw after 32 identical shuffles", () => {
    const draw = makeExamDraw();
    const exam = { ...lessons.test4.exam!, keys: "fjdk" };
    const firstDraw = "dkfj".repeat(10);
    expect(exam.length).toBe(firstDraw.length);
    const swapsPerShuffle = firstDraw.length - 1;
    const random = vi.spyOn(Math, "random");
    random.mockImplementation(() => {
      if (random.mock.calls.length > 32 * swapsPerShuffle) throw new Error("More than 32 shuffles");
      return 0.99999;
    });
    // Swap the two pairs in each fjdk block to match the next round's alternating draw.
    for (let i = swapsPerShuffle; i > 0; i--) {
      const j = i % 4 >= 2 ? i - 2 : i;
      random.mockReturnValueOnce((j + 0.5) / (i + 1));
    }
    expect(draw(exam).groups.join("")).toBe(firstDraw);
    expect(random).toHaveBeenCalledTimes(swapsPerShuffle);
    random.mockClear();
    expect(draw(exam).groups.join("")).toBe("kfjd".repeat(10));
    expect(random).toHaveBeenCalledTimes(32 * swapsPerShuffle);
  });
  it.each([["test5", 4], ["test4", 3], ["test3", 3], ["test2", 2], ["test1", 2]] as const)(
    "%s allows at most %i misses, even after a pause", (id, limit) => {
      expect(attempt(id, limit, true)).toMatchObject({ passed: true, speed: null });
      expect(attempt(id, limit + 1).passed).toBe(false);
    },
  );
  it("does not round a dan2 accuracy below 96% up to a pass", () => {
    expect(attempt("dan2", 4)).toMatchObject({ accuracy: 100 * 110 / 114, passed: true });
    const below = attempt("dan2", 5);
    expect(below.accuracy).toBe(100 * 110 / 115);
    expect(below.accuracy).toBeLessThan(lessons.dan2.exam!.threshold);
    expect(Math.round(below.accuracy)).toBe(lessons.dan2.exam!.threshold);
    expect(below.passed).toBe(false);
  });
  it("counts correct keys strictly after the first attempt", () => {
    expect(attempt("test5", 0).speed).toBe(1.95);
    expect(attempt("test5", 1).speed).toBe(2);
    expect(attempt("test5", 0, false, 0).speed).toBeNull();
    expect(result("intro", strike(begin("intro", true), "f", 10)).speed).toBeNull();
  });
});

describe("private progress", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("gates lessons and tests, opens both paths after 2級, and never relocks", () => {
    let p = fresh();
    const open = () => stages.filter(stage => !lockedBy(p, stage)).map(s => s.lessons[0].id);
    expect(open()).toEqual(["intro"]);
    expect(finish(p, "test1", "solo")).toBe(p);
    p = finish(p, "intro", null);
    expect(open()).toEqual(["intro", stages[1].lessons[0].id]);
    for (const [index, stage] of stages.entries()) {
      if (!stage.exam || stage.branch || !stages[index + 1]) continue;
      const exam = stage.exam.id;
      const last = stage.lessons.at(-1)!.id;
      const next = stages[index + 1].lessons[0].id;
      p = finish(p, last, null);
      expect(open()).not.toContain(next);
      expect(nextStep(p, last)).toBe(exam);
      p = finish(p, exam, null);
      expect(open()).not.toContain(next);
      expect(nextStep(p, exam)).toBe(exam);
      if (stage.dan) expect(finish(p, exam, "guided")).toBe(p);
      p = finish(p, exam, stage.dan ? "solo" : "guided");
      expect(p.resume).toBe(next);
      expect(open()).toContain(next);
      p = finish(p, exam, null);
      expect(open()).toContain(next);
    }
    expect(open()).toEqual(expect.arrayContaining(["kana", "semicolon"]));
    expect(nextStep(p, "formulas")).toBe("shortPhrases");
    expect(finish(p, "test1", "solo").exams.test1).toEqual(["guided", "solo"]);
    expect(nextStep(p, "mixedReport")).toBe("mixedAccuracy");
    expect(nextStep(p, "mixedAccuracy")).toBe("dan5");
    p = finish(p, "dan5", "solo");
    expect(nextStep(p, "dan5")).toBeUndefined();
    expect(p.resume).toBe("mixedNotes");
    expect(bestPass(finish(p, "test1", "solo").exams)?.id).toBe("dan5");
  });
  it("does not unlock a higher grade via a saved resume pointer or practice history", () => {
    const legacy = { ...fresh(), resume: "test1", completed: stages.flatMap(s => s.lessons.map(l => l.id)) };
    vi.stubGlobal("window", { localStorage: { getItem: () => JSON.stringify(legacy) } });
    expect(readProgress().resume).toBe(stages.find(s => s.exam)?.exam?.id);
    expect(readProgress().completed).toContain("mix");
    expect(readProgress().exams.test5).toBeNull();
  });
  it("never demotes and keeps both passes after retries", () => {
    let afterEntry = finish(fresh(), "intro", null);
    expect(afterEntry.resume).toBe(stages[1].lessons[0].id);
    for (const stage of stages.slice(1, stages.indexOf(lessons.test5.stage))) {
      if (stage.exam) afterEntry = finish(afterEntry, stage.exam.id, "guided");
    }
    expect(finish(afterEntry, "home", null).resume).toBe("test5");
    const after5 = finish(afterEntry, "test5", "guided");
    expect(after5.resume).toBe("reach");
    const solo = finish(after5, "test4", "solo");
    expect(solo.completed).toEqual(["intro"]);
    expect(solo.resume).toBe("ei");
    const both = finish(solo, "test4", "guided");
    expect(finish(both, "test4", null).exams).toMatchObject({ test4: ["solo", "guided"], test5: ["guided"] });
    const after3 = finish(both, "test3", "guided");
    const after2 = finish(after3, "test2", "solo");
    const top = finish(after2, "test1", "guided");
    expect(bestPass(finish(top, "test3", "solo").exams)?.id).toBe("test1");
    expect(finish(after3, "test2", null).resume).toBe("test2");
    expect(finish(after3, "test2", "solo").resume).toBe("kana");
  });
  it("upgrades a 4級 save, preserves a later manual review, and clears only training data", () => {
    const storage = "dakenbu_training_v2";
    const data = new Map([["member", "kept"]]);
    vi.stubGlobal("window", { localStorage: {
      setItem: (k: string, v: string) => data.set(k, v), getItem: (k: string) => data.get(k),
      removeItem: (k: string) => data.delete(k),
    } });
    data.set("dakenbu_training_v1", JSON.stringify({ guide: false, completed: ["intro", "mix"], resume: "mix",
      exams: { test4: ["solo"], test5: null } }));
    const p = readProgress();
    expect(p).toMatchObject({ guide: false, layout: "jis", resume: "ei", exams: {test4: ["solo"], test1: null} });
    p.layout = "us";
    p.resume = "mix";
    expect(saveProgress(p)).toBe(true);
    expect(readProgress()).toEqual(p);
    for (const bad of ["broken", JSON.stringify({ ...p, resume: "__proto__" }), '{"guide":true}']) {
      data.set(storage, bad);
      expect(readProgress()).toEqual(fresh());
    }
    expect(saveProgress(null)).toBe(true);
    expect(data).toEqual(new Map([["member", "kept"], [storage, JSON.stringify({ generation: "000000000001", state: "cleared" })]]));
    expect(readProgress()).toEqual(fresh());
  });
  it("can run without storage", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("unavailable"); } });
    expect(readProgress()).toEqual(fresh());
    expect(saveProgress(fresh())).toBe(false);
  });
});
