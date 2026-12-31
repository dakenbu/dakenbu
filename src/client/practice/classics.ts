import { matchesClassicReading } from "../../shared/classic-typing";
import { kimariji, type OguraPoem } from "../../shared/ogura";
import { JapaneseTypingEngine } from "../../shared/typing-engine.ts";

export const modes = {
  full: "一首通し", lower: "下の句当て", author: "作者当て", kimari: "決まり字", hundred: "百首通し",
};
export type Mode = keyof typeof modes;
export const memoryMode = (mode: Mode) => mode !== "full" && mode !== "hundred";

export function authorReadings(item: OguraPoem) {
  return item.number === 17 ? [item.authorReading, "ありわらのなりひらあそん"] : [item.authorReading];
}

export interface Round {
  item: OguraPoem;
  mode: Mode;
  input: string;
  usedModel: boolean;
  status: "editing" | "wrong" | "done";
}

export function start(item: OguraPoem, mode: Mode): Round {
  return { item, mode, input: "", usedModel: !memoryMode(mode), status: "editing" };
}

function readings({ item, mode }: Round) {
  if (mode === "author") return authorReadings(item);
  const parts = memoryMode(mode) ? item.segments.slice(3) : item.segments;
  return [parts.map(part => part.reading).join("")];
}

export function promptFor(round: Round) {
  const { mode, item } = round;
  if (!round.usedModel && round.status !== "done") {
    if (mode === "kimari") return { segments: [{ text: kimariji(item.number), reading: "" }] };
    return { segments: mode === "author" ? item.segments : item.segments.slice(0, 3) };
  }
  return {
    segments: item.segments,
    example: new JapaneseTypingEngine(readings(round)[0]).getDisplayState().remainingRomaji,
  };
}

export type Action = { type: "edit"; input: string } | { type: "show" | "confirm" | "retry" };

export function update(round: Round, action: Action): Round {
  if (action.type === "retry") return start(round.item, round.mode);
  if (round.status === "done") return round;
  switch (action.type) {
    case "edit": return { ...round, input: action.input, status: "editing" };
    case "show": return { ...round, usedModel: true };
    case "confirm": return { ...round, status: readings(round).some(reading => matchesClassicReading(reading, round.input)) ? "done" : "wrong" };
  }
}
