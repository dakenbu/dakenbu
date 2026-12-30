import { fixedRelayTurn } from "../../shared/fixed-relay";
import type { FixedPersonal, FixedRow } from "../../shared/fixed-relay-live";
import type { FixedRelayMatch, FixedRunner } from "./fixed-relay-match";

export function fixedRows(match: FixedRelayMatch, runners: FixedRunner[], now: number): FixedRow[] {
  const { race } = match;
  const n = race.draw.config.wordsPerLeg;
  return match.teams.map((team): FixedRow => {
    const { outcome, passes, receipts } = race.teams[team];
    const turn = fixedRelayTurn(race, team);
    const leg = turn?.leg ?? (outcome?.status === "dnf" ? outcome.leg : passes.length);
    const row = {
      team, leg, passages: passes.map(p => p.cumulativeMs), completed: 0, total: passes.length * n,
    };
    const runner = runners.find(r => r.team === team && r.leg === leg)!;
    if (!turn || outcome) {
      // Preserve the last partial split for spectators, never for ranking.
      const completed = outcome?.status === "dnf" ? runner.sample?.completed ?? 0 : 0;
      return { ...row, phase: outcome!.status, outcome, completed, total: row.total + completed };
    }
    const next = runners.find(r => r.team === team && r.leg === leg + 1);
    const { sample } = runner;
    const countdown = now < turn.startsAt;
    const at = sample?.at ?? turn.startsAt;
    const completed = sample?.completed ?? 0;
    return {
      ...row, current: runner.name, next: next?.name, startsAt: turn.startsAt,
      phase: countdown ? "countdown" : turn.confirming ? "confirming" :
        receipts.some(r => r.leg === leg) ? "awaiting" : "typing",
      completed, total: row.total + completed,
      at: countdown ? undefined : at, stale: !countdown && now - at >= 3000,
    };
  });
}

export function fixedPersonal(match: FixedRelayMatch, runner: FixedRunner): FixedPersonal {
  const { team, leg, name } = runner;
  const { passes, receipts, outcome } = match.race.teams[team];
  const pass = passes[leg - 1];
  if (pass) return {
    team, leg, name, status: "accepted", elapsedMs: pass.elapsedMs,
    cumulativeMs: pass.cumulativeMs, correctionMs: pass.correctionMs,
  };
  const reason = outcome?.status === "dnf" && outcome.leg === leg ? outcome.reason : undefined;
  const status = reason && reason !== "timeout" ? reason : !runner.called ? "not-called" :
    receipts.some(r => r.leg === leg) ? "rejected" : "missing";
  return { team, leg, name, status };
}
