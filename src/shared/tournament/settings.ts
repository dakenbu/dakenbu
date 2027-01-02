import { validCupConfig } from "../cup-rules";
import { TEMP_PACKS } from "../room-live";
import { fixedRelayPlan, FIXED_RELAY_DEFAULTS } from "../fixed-relay";
import { validTemporaryExchange } from "../exchange-rules";
import { relayDeadline } from "../relay-rules";
import { seriesDeadline } from "../series-rules";
import type { MatchConfig } from "./index";

export function validMatchConfig(config: MatchConfig) {
  return config.mode === "cup" ? !("wordsPerLeg" in config) && validCupConfig(config) : validTemporaryExchange(config);
}

/** Minutes are the organizer's setting; the effective upper bound may fall within a minute. */
export function matchStartDeadline(openedAt: number, config: MatchConfig, selectedPack: string = FIXED_RELAY_DEFAULTS.packId) {
  const requested = openedAt + config.signupMinutes * 60_000;
  switch (config.mode) {
    case "relay": {
      if (config.wordsPerLeg === undefined) return Math.min(requested, relayDeadline(openedAt, config.teamSize));
      const packId = TEMP_PACKS.find(pack => pack.id === selectedPack)?.id;
      if (!packId) throw new Error("Invalid fixed relay pack");
      const plan = fixedRelayPlan({ ...config, teamCount: config.teamCount ?? 2,
        wordsPerLeg: config.wordsPerLeg, packId }, openedAt);
      if (!plan) throw new Error("Invalid fixed relay");
      return plan.startBy;
    }
    case "series": return Math.min(requested, seriesDeadline(openedAt, 1));
    default: return requested;
  }
}
