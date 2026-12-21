import { resolve } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { mapChallenges } from "../src/shared/challenges.ts";
import { parseChallengeCsv } from "../src/shared/challenge-csv.ts";
import { rankName } from "../src/shared/training-rank.ts";
import { compileCheers } from "../src/shared/training-cheers.ts";
import { compileTrainingCourse, checkPublicReadings } from "../src/shared/training-course.ts";

// Compile once per build target, keeping CSV parsing out of the game and score API.
export function challengeWords(): Plugin {
  const name = "virtual:challenge-words";
  const cheers = "virtual:training-cheers";
  const training = "virtual:training-course";
  const exams = "virtual:training-exams";
  const index = "virtual:practice-index";
  return {
    name: "challenge-words",
    resolveId(id) {
      if (id === name || id === training || id === exams || id === cheers || id === index) return "\0" + id;
    },
    load(id) {
      if (!id.startsWith("\0") || ![name, training, exams, cheers, index].includes(id.slice(1))) return;
      const read = (path: string) => {
        this.addWatchFile(resolve(path));
        return readFileSync(path, "utf8");
      };
      if (id === "\0" + cheers) {
        return "export default " + JSON.stringify(compileCheers(read("data/training-cheers.csv")));
      }
      const course = id !== "\0" + name
        ? compileTrainingCourse(JSON.parse(read("data/training.json")), read("data/training.csv"))
        : null;
      if (course && id === "\0" + index) {
        // Emit just the published IDs and labels. Omit all prompt text.
        const files = readdirSync("data/practice").filter(name => name.endsWith(".json")).sort();
        const passage = files.map(file => ({
          id: file.slice(0, -5), title: JSON.parse(read("data/practice/" + file)).title,
        }));
        const lesson = course.flatMap(s => s.lessons.map(({ id, title }) => ({ id, title })));
        const exam = course.flatMap(s => s.exam ?
          [{ id: s.exam.id, title: (rankName(s) || s.label || s.title) + "の力だめし" }] : []);
        return "export default " + JSON.stringify({ lesson, exam, passage });
      }
      if (course && id === "\0" + exams) {
        const rules = course.flatMap(({ exam }) => {
          if (!exam) return [];
          const { id, grade, dan, threshold, counts, branch } = exam;
          return [{ id, grade, dan, threshold, counts, branch }];
        });
        return "export default " + JSON.stringify(rules);
      }
      const banks = mapChallenges((key, course) => {
        const path = `data/challenges/${key}.csv`;
        return parseChallengeCsv(path, key, course.wordCount, read(path));
      });
      if (course) {
        for (const [subject, words] of Object.entries(banks)) checkPublicReadings(course, subject, words);
      }
      return "export default " + JSON.stringify(course ?? banks);
    },
  };
}
