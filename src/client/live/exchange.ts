import type { ExchangeNotice } from "../../shared/exchange";
import { LIVE_CAPACITY, type LiveLobby, type LiveView } from "../../shared/room-live";

export const modes = { total: "チーム総得点", wins: "1対1の勝ち数" };
export const teams = ["blue", "white"] as const;
export const teamNames = { blue: "青", white: "白" };
export const outcomes = { blue: "青の勝ち", white: "白の勝ち", draw: "引き分け", void: "不成立" };

// Only a player taking a seat in an exchange needs the software keyboard.
export async function loadExchangePrompt() {
  return (await import("./ExchangePrompt")).ExchangePrompt;
}

export function lobbyCapacity(lobby: LiveLobby) {
  return lobby.exchange ? lobby.exchange.teamSize * 2 : LIVE_CAPACITY;
}

// A notice describes the current phase only. Do not enqueue it or play it
// back when an old snapshot arrives or the page returns from the background.
export function currentExchangeNotice(view: LiveView, now: number): ExchangeNotice | undefined {
  const { round, result, owner } = view;
  if (!view.temporary) return;
  const notice = round?.kind === "game" ? round.exchange?.notice : !round ? result?.exchange?.notice : undefined;
  if (!notice || notice.output !== "screen" || now < notice.at || now >= notice.expiresAt) return;
  if (round?.kind === "game") {
    if ((owner || round.participant) && notice.kind === "start" &&
      notice.at === round.startsAt && now < round.endsAt) return notice;
  } else if (result && (owner || result.participant) && notice.kind === "result" &&
    notice.at === result.revealedAt) return notice;
}
