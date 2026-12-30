import { FIXED_RELAY_DEFAULTS, fixedRelayPlan } from "../../shared/fixed-relay";
import { durationLabel } from "./clock";
import { exchangeTeamNames, type ExchangeConfig, type ExchangeNotice } from "../../shared/exchange";
import { RELAY_LEAD, relayTiming } from "../../shared/relay";
import { seriesDeadline } from "../../shared/series-rules";
import { LIVE_CAPACITY, TEMP_START_WINDOW, type LiveLobby, type LiveView } from "../../shared/room-live";

export const modes = { total: "チーム総得点", series: "3戦マッチ", wins: "1対1の勝ち数", relay: "打鍵リレー" };
export const seriesFormat = "60秒×3戦・休憩各5分";
export const teams = ["blue", "white"] as const;
export const teamNames = exchangeTeamNames;
export const outcomes = { blue: "青の勝ち", white: "白の勝ち", draw: "引き分け", void: "不成立" };

export function relayDuration(teamSize: number) {
  return durationLabel(relayTiming(0, teamSize).endsAt);
}

// Durations are independent of the selected book. Use a relative opening
// time in the form, then show the actual room deadline from the lobby.
export function fixedPlan({ mode, teamSize, teamCount = 2, signupMinutes, wordsPerLeg }: ExchangeConfig) {
  if (mode !== "relay" || wordsPerLeg === undefined) return;
  return fixedRelayPlan({ ...FIXED_RELAY_DEFAULTS, teamCount, teamSize, signupMinutes, wordsPerLeg }, 0);
}

export function fixedFormat(config: ExchangeConfig) {
  const plan = fixedPlan(config);
  if (plan) return `1人${config.wordsPerLeg}題・チーム計${plan.wordCount}題・最長${durationLabel(plan.durationMs)}`;
}

export function startLimit(config: ExchangeConfig) {
  const { mode, teamSize, signupMinutes } = config;
  const fixed = fixedPlan(config);
  if (fixed) return durationLabel(fixed.startBy);
  if (mode === "series") return durationLabel(Math.min(signupMinutes * 60_000, seriesDeadline(0, 1)));
  if (mode !== "relay") return signupMinutes + "分";
  const anchor = relayTiming(RELAY_LEAD, teamSize).startsAt;
  return durationLabel(Math.min(signupMinutes * 60_000, TEMP_START_WINDOW - anchor));
}

// Only a player taking a seat in an exchange needs the software keyboard.
export async function loadExchangePrompt(cup = false) {
  const prompts = await import("./ExchangePrompt");
  return cup ? prompts.CupPrompt : prompts.ExchangePrompt;
}

export function lobbyCapacity(lobby: LiveLobby) {
  return lobby.exchange ? lobby.exchange.teamSize * (lobby.exchange.teamCount ?? 2) : lobby.cup?.size ?? LIVE_CAPACITY;
}

export function maxTeamSize(teamCount: number) {
  return Math.floor(LIVE_CAPACITY / teamCount);
}

export function exchangeTitle({ mode, teamSize, teamCount = 2, wordsPerLeg }: ExchangeConfig) {
  return `${wordsPerLeg ? "固定題数リレー" : modes[mode]}・${teamCount > 2 ? teamCount + "チーム・" : ""}各${teamSize}人`;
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
