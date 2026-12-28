import { createHash } from "node:crypto";
import { prepareKanaPack } from "../src/shared/kana-input-engine.ts";
import { dirname, resolve } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { passageSummary } from "../src/client/practice/manuscript.ts";
import { mapChallenges } from "../src/shared/challenges.ts";
import { parseChallengeCsv } from "../src/shared/challenge-csv.ts";
import { rankName } from "../src/shared/training-rank.ts";
import { compileCheers } from "../src/shared/training-cheers.ts";
import { checkTrainingRevisions, trainingVersion } from "./training-revisions.ts";
import { compileKanaTraining } from "./kana-training.ts";
import { checkKanaRevisions, kanaVersion } from "./kana-training-revisions.ts";
import { compileTrainingCourse, checkPublicReadings } from "../src/shared/training-course.ts";

// Compile once per build target, keeping CSV parsing out of the game and score API.
export function challengeWords(): Plugin {
  const name = "virtual:challenge-words";
  const cheers = "virtual:training-cheers";
  const clips = "virtual:cheer-clips";
  const training = "virtual:training-course";
  const kana = "virtual:kana-training";
  const exams = "virtual:training-exams";
  const index = "virtual:practice-index";
  const summaries = "virtual:passage-summaries";
  const modules = new Set([name, training, kana, exams, cheers, clips, index, summaries]);
  return {
    name: "challenge-words",
    resolveId(id) {
      if (modules.has(id)) return "\0" + id;
    },
    hotUpdate({ type, file, modules }) {
      // addWatchFile covers edits, but a new manuscript is not yet a dependency.
      if (type === "update" || !file.endsWith(".json") || dirname(file) !== resolve("data/practice")) return;
      const changed = new Set(modules);
      for (const id of [index, summaries]) {
        const catalog = this.environment.moduleGraph.getModuleById("\0" + id);
        if (catalog) changed.add(catalog);
      }
      return [...changed];
    },
    load(id) {
      if (!id.startsWith("\0") || !modules.has(id.slice(1))) return;
      if (id === "\0" + clips) {
        // Vite can expand Object.keys(glob) at transform time and still watch
        // additions/removals. Avoid thousands of ?url module requests in dev.
        // node_modules is a valid speaker ID. Keep dotfiles and hidden folders out.
        const pattern = '"/src/client/audio/cheers/[^.]*/[^.]*-*.{mp3,wav}"';
        if (this.environment.config.command === "serve") {
          return `const paths = Object.keys(import.meta.glob(${pattern}, { exhaustive: true }));
            export default Object.fromEntries(paths.map(path => [path, import.meta.env.BASE_URL + path.slice(1)]));`;
        }
        return `export default import.meta.glob(${pattern}, { exhaustive: true, eager: true, query: "?url&no-inline", import: "default" });`;
      }
      const read = (path: string) => {
        this.addWatchFile(resolve(path));
        return readFileSync(path, "utf8");
      };
      const manuscripts = () => readdirSync("data/practice").filter(file => file.endsWith(".json")).sort()
        .map(file => ({ ...JSON.parse(read("data/practice/" + file)), id: file.slice(0, -5) }));
      if (id === "\0" + summaries) {
        return "export default " + JSON.stringify(manuscripts().map(passageSummary));
      }
      if (id === "\0" + cheers) {
        return "export default " + JSON.stringify(compileCheers(read("data/training-cheers.csv")));
      }
      let kanaExport = "";
      if (id === "\0" + kana || id === "\0" + exams) {
        const stages = compileKanaTraining(JSON.parse(read("data/kana-training.json")));
        if (this.environment.config.command === "build")
          checkKanaRevisions(stages, JSON.parse(read("data/kana-training-revisions.json")));
        kanaExport = `export const kanaVersion = ${JSON.stringify(kanaVersion(stages))};\n`;
        if (id === "\0" + kana) return kanaExport + "export default " + JSON.stringify(stages);
      }
      const course = id !== "\0" + name
        ? compileTrainingCourse(JSON.parse(read("data/training.json")), read("data/training.csv"))
        : null;
      if (course && this.environment.config.command === "build")
        checkTrainingRevisions(course, JSON.parse(read("data/training-revisions.json")));
      if (course && id === "\0" + index) {
        // Emit just the published IDs and labels. Omit all prompt text.
        const passage = manuscripts().map(({ id, title }) => ({ id, title }));
        const lesson = course.flatMap(s => s.lessons.map(({ id, title }) => ({ id, title })));
        const exam = course.flatMap(s => s.exam ?
          [{ id: s.exam.id, title: (rankName(s) || s.label || s.title) + "の力だめし" }] : []);
        return "export default " + JSON.stringify({ lesson, exam, passage });
      }
      // Only practice IDs and editions determine whether an open page must reload.
      const versionExport = course ? `export const trainingVersion = ${JSON.stringify(trainingVersion(course))};\n` : "";
      if (course && id === "\0" + exams) {
        const rules = course.flatMap(({ exam }) => {
          if (!exam) return [];
          const { id, grade, dan, threshold, counts, branch } = exam;
          return [{ id, grade, dan, threshold, counts, branch }];
        });
        return versionExport + kanaExport + "export default " + JSON.stringify(rules);
      }
      const banks = mapChallenges((key, course) => {
        const path = `data/challenges/${key}.csv`;
        return parseChallengeCsv(path, key, course.wordCount, read(path));
      });
      if (course) {
        for (const [subject, words] of Object.entries(banks)) checkPublicReadings(course, subject, words);
        return versionExport + "export default " + JSON.stringify(course);
      }
      // Stamp the actual rules as well as the words. An edit to the dictionary,
      // validation rules or shuffle must invalidate an unsubmitted old run.
      const shared = ["data/reading-variants.json", "src/shared/reading-variants.ts",
        "src/shared/typing-engine.ts", "src/shared/typing-queue.ts"].map(read);
      const roman = ["src/shared/word-typing.ts", "src/shared/number-readings.ts"].map(read);
      const jis = ["src/shared/kana-layout.ts", "src/shared/kana-input-engine.ts"].map(read);
      const revisions = mapChallenges(key => {
        const pack = prepareKanaPack(banks[key]);
        if (!pack.ok) throw new Error(`${key} 第${pack.wordIndex + 1}問をかな入力で準備できません`);
        const revision = (rules: string[]) =>
          createHash("sha256").update(JSON.stringify([key, banks[key], shared, rules])).digest("hex");
        return { roman: revision(roman), kana: revision(jis) };
      });
      return `export const revisions = ${JSON.stringify(revisions)};\nexport default ${JSON.stringify(banks)}`;
    },
  };
}
