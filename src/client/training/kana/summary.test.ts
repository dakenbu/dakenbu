import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import course from "virtual:kana-training";
import { strokes } from "../../../shared/kana-training";
import { initialProgress, selectable, type Entry } from "./progress";
import { KanaRun, preparePlan } from "./run";
import { Summary } from "./Summary";

it.each(["mistake", "updates"] as const)("打数不一致なら元の復習からやり直せる　%s", from => {
  const progress = initialProgress();
  const trial = course[0].lessons[0];
  // Treat the trial as the updated exercise so it is always unlocked.
  const task = { ...trial, revision: 2 };
  const local = [{ ...course[0], lessons: [task] }, ...course.slice(1)];
  const entry: Entry = from === "mistake" ? { from, task } : { from, task, targets: [task] };
  if (from === "updates") progress.completed[task.id] = { revision: 1, misses: 1 };
  expect(selectable(local, progress, entry)).toBe(true);
  const run = new KanaRun(preparePlan(entry).plan!, progress);
  for (const w of task.words) for (const s of strokes(w.reading)) run.stroke(s, 0);
  run.logs.pop();
  expect(run.result()).toBeNull();
  const html = renderToStaticMarkup(createElement(Summary, { run, progress, start() {}, exit() {}, reload: false }));
  expect(html).toContain("記録は付きません");
  expect(html).toContain('data-entry="' + from + '"');
  expect(html).not.toContain('disabled=');
  expect(html).not.toContain("復習完了");
});
