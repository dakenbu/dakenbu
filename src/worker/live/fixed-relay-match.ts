import { LIVE_LEAD } from "../../shared/room-live";
import { exchangeTeams, type ExchangeTeam } from "../../shared/exchange";
import {
  confirmFixedRelay, fixedRelayResult, fixedRelayTurn, submitFixedRelay, withdrawFixedRelay,
  type FixedAttendance, type FixedRelayRace,
} from "../../shared/fixed-relay";
import type { FixedRelayInput, FixedResult } from "../../shared/fixed-relay-live";

export interface FixedRunner {
  team: ExchangeTeam;
  leg: number;
  name: string;
  called: boolean;
  limitMs: number;
  notifiedAt?: number;
  sample?: { seq: number; completed: number; at: number };
}

// The caller authenticates the selected screen and serializes arrivals.
// No I/O between validation, checking the next seat and committing H.
export class FixedRelayMatch {
  readonly teams;
  result?: FixedResult;
  // Order status replies against broadcasts without broadcasting every sample.
  sampleVersion = 0;
  private tick: number;

  constructor(readonly id: string, public race: FixedRelayRace) {
    this.teams = exchangeTeams(race.draw.config.teamCount);
    // Keep a three-second spectator lease alive through the four-second cue.
    this.tick = race.startsAt - LIVE_LEAD + 1000;
  }

  get deadline() { return this.result ? Infinity : Math.min(this.tick, this.race.deadline); }

  advance(now: number) {
    if (now < this.deadline) return false;
    if (now >= this.race.deadline) {
      for (const team of this.teams) {
        const turn = fixedRelayTurn(this.race, team);
        if (turn) this.race = confirmFixedRelay(this.race, team, turn.leg, now);
      }
      this.result = fixedRelayResult(this.race);
    }
    this.tick = now + 1000;
    return true;
  }

  sample(runner: FixedRunner, input: Extract<FixedRelayInput, { type: "fixed-progress" }>, at: number) {
    const turn = fixedRelayTurn(this.race, runner.team);
    if (input.id !== this.id || input.leg !== runner.leg || turn?.leg !== runner.leg || turn.confirming ||
      at < turn.startsAt || at >= this.race.deadline) return;
    const completed = Math.min(input.completed, this.race.draw.config.wordsPerLeg - 1);
    const old = runner.sample;
    if (old && (input.seq <= old.seq || completed < old.completed)) return;
    runner.sample = { seq: input.seq, completed, at };
    this.sampleVersion++;
  }

  receive(runner: FixedRunner, input: FixedRelayInput, arrivedAt: number,
    attendance: (team: ExchangeTeam, leg: number, at: number) => Exclude<FixedAttendance, "pending">,
    clock: () => number) {
    const { team, leg } = runner;
    if (input.id !== this.id || input.leg !== leg) return;
    const state = this.race.teams[team];
    if ("submission" in input) {
      const receipt = state.receipts.find(r => r.leg === leg && r.id === input.submission);
      if (receipt || input.type === "fixed-receipt") return receipt;
    }
    const turn = fixedRelayTurn(this.race, team);
    if (turn?.leg !== leg || arrivedAt >= this.race.deadline) return;
    if (input.type === "fixed-start") {
      // A missing marker is worth zero. Never infer one from progress,
      // accept a second marker, or backdate an attempt after a submission.
      if (arrivedAt >= turn.startsAt && runner.notifiedAt === undefined && !runner.sample &&
          !state.receipts.some(receipt => receipt.leg === leg)) runner.notifiedAt = arrivedAt;
      return;
    }
    if (input.type === "fixed-progress") {
      this.sample(runner, input, arrivedAt);
      return;
    }
    if (input.type === "fixed-withdraw") {
      this.race = withdrawFixedRelay(this.race, team, leg, arrivedAt, input.reason);
      this.result = fixedRelayResult(this.race);
      return;
    }
    const { packId, teamSize } = this.race.draw.config;
    const { race, receipt } = submitFixedRelay(this.race, team, {
      leg, arrivedAt, eligible: true, id: input.submission,
      logs: input.logs.map(([number, completed, correctKeys]) => ({
        wordId: packId + "-w-" + number, completed, correctKeys,
      })),
    }, runner);
    this.race = race;
    if (receipt.accepted) {
      const confirmedAt = Math.max(arrivedAt, clock());
      const next = leg < teamSize ? attendance(team, leg + 1, confirmedAt) : "pending";
      this.race = confirmFixedRelay(race, team, leg, confirmedAt, next);
      this.result = fixedRelayResult(this.race);
    }
    return receipt;
  }
}
