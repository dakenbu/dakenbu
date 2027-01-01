import { kimariji, type OguraPoem } from "../../shared/ogura";
import type { InputMethod } from "../../shared/types";
import type { TypingDisplayState } from "../../shared/typing-engine";

export const modes = {
  full: "一首通し", lower: "下の句当て", author: "作者当て", kimari: "決まり字", hundred: "百首通し",
};
export type Mode = keyof typeof modes;
export const memoryMode = (mode: Mode) => mode !== "full" && mode !== "hundred";

export function authorReadings(item: OguraPoem) {
  return item.number === 17 ? [item.authorReading, "ありわらのなりひらあそん"] : [item.authorReading];
}

export type Answer = (TypingDisplayState & { missedOnFinish?: boolean }) | { isCompleted: true; kana: string };

export interface Round {
  item: OguraPoem;
  mode: Mode;
  method: InputMethod;
  usedModel: boolean;
  status: "playing" | "done";
  answer?: Answer;
}

export function start(item: OguraPoem, mode: Mode, method: InputMethod = "roman"): Round {
  return { item, mode, method, usedModel: !memoryMode(mode), status: "playing" };
}

export function promptFor(round: Round) {
  const { mode, item } = round;
  if (!round.usedModel && round.status !== "done") {
    if (mode === "kimari") return { segments: [{ text: kimariji(item.number), reading: "" }] };
    return { segments: mode === "author" ? item.segments : item.segments.slice(0, 3) };
  }
  return { segments: item.segments };
}

export type Action = { type: "show" | "retry" } | { type: "complete"; answer: Answer };

export function update(round: Round, action: Action): Round {
  if (action.type === "retry") return start(round.item, round.mode, round.method);
  if (round.status === "done") return round;
  switch (action.type) {
    case "show": return round.usedModel ? round : { ...round, usedModel: true };
    case "complete": return action.answer.isCompleted ? { ...round, status: "done", answer: action.answer } : round;
  }
}
