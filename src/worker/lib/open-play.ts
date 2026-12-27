import { mapChallenges, type ChallengeId } from "../../shared/challenges";
import { isValidKanaKeyCount, prepareKanaPack, type PreparedKanaPrompt } from "../../shared/kana-input-engine";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import { firstAt, typingQueue } from "../../shared/typing-queue";
import type { OpenSubmission, WordItem } from "../../shared/types";
import { isValidWordKeyCount, type WordKeyCountCache } from "../../shared/word-typing";
import { verifySoloLogs } from "./score-submission";

const roman: WordKeyCountCache = new Map();
const kana = new Map<ChallengeId, Map<WordItem, PreparedKanaPrompt>>();
const indices = mapChallenges(id => new Map(CHALLENGE_WORDS[id].map((word, i) => [word.id, i])));

export function firstIndex(topic: ChallengeId, id: string) {
  return indices[topic].get(id);
}

// Each Worker build contains exactly one revision per course and method.
function preparedKana(topic: ChallengeId) {
  const cached = kana.get(topic);
  if (cached) return cached;
  const words = CHALLENGE_WORDS[topic];
  const pack = prepareKanaPack(words);
  if (!pack.ok) throw new Error("Unsupported public kana course");
  const ready = new Map(words.map((word, i) => [word, pack.prompts[i]]));
  kana.set(topic, ready);
  return ready;
}

export function verifyOpenPlay(
  topic: ChallengeId, first: number, seed: number,
  data: Pick<OpenSubmission, "method" | "wordLogs" | "correctKeys" | "missKeys" | "completedWords">,
) {
  const queue = typingQueue(firstAt(CHALLENGE_WORDS[topic], first), "timed", undefined, seed);
  const prompts = data.method === "kana" ? preparedKana(topic) : null;
  const checked = verifySoloLogs(data.wordLogs, log => {
    const item = queue.next();
    if (item.done || log.wordId !== item.value.word.id) return "出題順が一致しません";
    const word = item.value.word;
    const valid = prompts ? isValidKanaKeyCount(prompts.get(word)!, log) : isValidWordKeyCount(word, log, roman);
    if (!valid) return "打鍵数に異常値が検出されました";
  });
  if ("error" in checked) return checked;
  const { correctKeys, missKeys, completedWords } = checked.totals;
  if (correctKeys !== data.correctKeys || missKeys !== data.missKeys || completedWords !== data.completedWords) {
    return { error: "打鍵記録の合計が一致しません" };
  }
  return checked;
}
