import { GAME_DURATION_SEC } from "../../shared/scoring";
import { CHALLENGES, RESULT_IMAGE } from "./challenges";
import { methodName } from "./open-result";
import { resultText } from "./practice";
import type { ResultImageInput } from "./result-image";

function clipboardAction(png: Blob) {
  try {
    if (typeof navigator.clipboard?.write !== "function" || typeof ClipboardItem !== "function" ||
        ClipboardItem.supports?.(RESULT_IMAGE.type) === false) return;
    return () => navigator.clipboard.write([new ClipboardItem({ [RESULT_IMAGE.type]: png })]);
  } catch {
    // Access to the clipboard itself may be restricted.
    return;
  }
}

function fileAction(png: Blob, name: string, text: string) {
  try {
    if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function") return;
    const files = [new File([png], name, { type: RESULT_IMAGE.type })];
    // A text-only implementation can ignore an unknown "files" member.
    if (navigator.canShare({ files }) && navigator.canShare({ files, text })) {
      return () => navigator.share({ files, text });
    }
  } catch {
    // File sharing is optional. Saving and copying remain independent.
  }
}

export function prepareResultShare({ topic, result, method }: ResultImageInput, png: Blob) {
  const course = CHALLENGES[topic];
  const text = resultText(course.title, result, GAME_DURATION_SEC, {
    path: course.path, method: methodName[method],
  });
  const name = `dakenbu-${topic}.png`;
  return {
    name,
    intent: `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`,
    copy: clipboardAction(png),
    share: fileAction(png, name, text),
  };
}
