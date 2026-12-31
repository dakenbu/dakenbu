import pilot from "../../../data/classics/pilot.json";
import { ticketLifetimeMs, type Card, type MatchView, type Seat } from "../../shared/karuta";
import { matchesClassicReading } from "../../shared/classic-typing";

export type Command = { key: string } & (
  | { op: "create"; issued: number }
  | { op: "join" | "sync" }
  | { op: "answer"; round: number; answer: string }
);
export type Match = {
  keys: string[];
  deck: Card[];
  winners: (Seat | null)[];
  start: number;
  expires: number;
};
const duration = 60_000;
const pause = 5_000;
const retention = 3_600_000;

function deck() {
  const cards = [1, 2, 3].map(number => {
    const { author, revision, segments } = pilot.find(p => p.number === number)!;
    return { number, author: author!, revision, segments: structuredClone(segments) };
  });
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function correct(card: Card, answer: string) {
  return matchesClassicReading(card.segments.slice(3).map(s => s.reading).join(""), answer);
}

function settle(match: Match, winner: Seat | null, end: number) {
  match.winners.push(winner);
  const left = 3 - match.winners.length;
  if (left) match.start = end + pause;
  match.expires = end + left * (pause + duration) + retention;
}

export function play(previous: Match | undefined, cmd: Command, now: number) {
  let match = previous;
  if (!match) {
    if (cmd.op !== "create" || now < cmd.issued || now >= cmd.issued + ticketLifetimeMs) return;
    match = { keys: [cmd.key], deck: deck(), winners: [], start: 0, expires: now + 600_000 };
  }
  if (now >= match.expires) return;
  if (cmd.op === "join" && match.keys.length === 1 && match.keys[0] !== cmd.key) {
    match.keys.push(cmd.key);
    match.start = now + 3000;
    match.expires = match.start + 3 * duration + 2 * pause + retention;
  }
  const seat = match.keys[0] === cmd.key ? 1 : match.keys[1] === cmd.key ? 2 : undefined;
  if (!seat || (cmd.op === "join" && seat !== 2) || (cmd.op === "create" && seat !== 1)) return;

  const { winners, deck: cards } = match;
  while (match.start && winners.length < 3 && now >= match.start + duration) {
    settle(match, null, match.start + duration);
  }
  let wrong = false;
  if (cmd.op === "answer" && match.start && now >= match.start && winners.length < 3 &&
      cmd.round === winners.length + 1) {
    if (correct(cards[winners.length], cmd.answer)) settle(match, seat, now);
    else wrong = true;
  }
  const phase = !match.start ? "waiting" : winners.length === 3 ? "finished"
    : now < match.start ? (winners.length ? "interval" : "ready") : "playing";
  const until = phase === "playing" ? match.start + duration : phase === "waiting" ? match.expires : match.start;
  const view: MatchView = {
    seat, phase, seconds: phase === "finished" ? 0 : Math.ceil((until - now) / 1000),
    scores: [winners.filter(w => w === 1).length, winners.filter(w => w === 2).length],
    results: winners.map((winner, i) => ({ winner, card: cards[i] })),
  };
  if (phase === "playing") {
    view.prompt = cards[winners.length].segments.slice(0, 3).map(s => s.reading).join("")
      .slice(0, 1 + Math.floor((now - match.start) / 1000));
    if (wrong) view.wrong = true;
  }
  return { match, view };
}

type Storage = Pick<DurableObjectStorage, "get" | "put" | "delete" | "setAlarm" | "deleteAlarm">;

// Called under the object's concurrency gate. A missing command is the alarm.
export async function handle(storage: Storage, cmd?: Command) {
  const previous = await storage.get<Match>("match");
  const now = Date.now();
  if (previous && now >= previous.expires) {
    await storage.setAlarm(now + 60_000);
    await storage.delete("match");
    await storage.deleteAlarm();
    return;
  }
  if (!cmd) {
    if (previous) await storage.setAlarm(previous.expires);
    else await storage.deleteAlarm();
    return;
  }
  const expires = previous?.expires;
  const count = previous?.winners.length;
  const result = play(previous, cmd, now);
  if (!result) return;
  const { match, view } = result;
  // On extension, let the earlier alarm read the committed expiry even if put fails.
  if (expires === undefined || match.expires < expires) await storage.setAlarm(match.expires);
  if (match.expires !== expires || match.winners.length !== count) await storage.put("match", match);
  return view;
}
