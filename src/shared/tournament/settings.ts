import { validCupConfig } from "../cup-rules";
import { exchangeRules } from "../exchange-rules";
import { relayDeadline } from "../relay-rules";
import { seriesDeadline } from "../series-rules";
import type { MatchConfig } from "./index";

export function validMatchConfig(config: MatchConfig) {
  return config.mode === "cup" ? validCupConfig(config) : exchangeRules.validConfig(config);
}

/** Minutes are the organizer's setting; the effective upper bound may fall within a minute. */
export function matchStartDeadline(openedAt: number, config: MatchConfig) {
  const requested = openedAt + config.signupMinutes * 60_000;
  switch (config.mode) {
    case "relay": return Math.min(requested, relayDeadline(openedAt, config.teamSize));
    case "series": return Math.min(requested, seriesDeadline(openedAt, 1));
    default: return requested;
  }
}
