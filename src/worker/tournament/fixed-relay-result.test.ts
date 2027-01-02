import { expect, it } from "vitest";
import {
  FIXED_RELAY_DEFAULTS, confirmFixedRelay, drawFixedRelay, fixedRelayPlan, fixedRelayResult,
  startFixedRelay, submitFixedRelay,
} from "../../shared/fixed-relay";
import { fixedPersonal } from "../live/fixed-relay-live";
import { FixedRelayMatch } from "../live/fixed-relay-match";
import { checkFixedRelayResult, type FixedTournamentResult } from "./fixed-relay-result";

// One anchor arrival offset from the deadline per team. Omission means a first-leg timeout.
function fixture(...offsets: (number | undefined)[]) {
  const config = { ...FIXED_RELAY_DEFAULTS, teamCount: offsets.length, teamSize: 2, wordsPerLeg: 1 };
  const plan = fixedRelayPlan(config, -4000)!;
  const words = ["a", "b"].map(id => ({ id, display: "し", reading: "し" }));
  const draw = drawFixedRelay(plan, { id: config.packId, revision: "1", words }, () => 0.5)!;
  const start = startFixedRelay(draw, -4000, -4000, { blue: "present", white: "present", red: "present" });
  if (start.status !== "started") throw Error(start.status);
  const match = new FixedRelayMatch("test", start.race);
  const lineup = match.teams.flatMap((team, i) => [1, 2].map(leg => ({
    team, leg, number: 2 * i + leg, name: team + leg, called: leg === 1 || offsets[i] !== undefined, limitMs: 50,
  })));
  const { deadline } = match.race;
  for (const [i, team] of match.teams.entries()) {
    const offset = offsets[i];
    if (offset === undefined) {
      match.race = confirmFixedRelay(match.race, team, 1, deadline);
      continue;
    }
    for (const leg of [1, 2]) {
      const arrivedAt = leg === 1 ? 1000 : deadline + offset;
      const logs = [{ wordId: draw.legs[leg - 1][0].id, completed: true, correctKeys: 2 }];
      const { race } = submitFixedRelay(match.race, team, { leg, arrivedAt, id: "1", eligible: true, logs },
        { notifiedAt: leg === 1 ? 50 : 4550, limitMs: 50 });
      match.race = confirmFixedRelay(race, team, leg, arrivedAt + 500, "present");
    }
  }
  const candidate = {
    ...fixedRelayResult(match.race)!,
    players: lineup.map(r => ({ number: r.number, ...fixedPersonal(match, r) })),
  };
  function check(change?: (copy: FixedTournamentResult) => void) {
    const copy = structuredClone(candidate);
    change?.(copy);
    return checkFixedRelayResult(match, lineup, copy);
  }
  return { match, lineup, candidate, check };
}

it("G1 名簿の全席を一度ずつ照合し、未完走区間と未出走も区別する", () => {
  const { check } = fixture(-1, undefined);
  expect(check()).toBe("valid");
  expect(check(c => c.players.pop())).toBe("invalid");
  expect(check(c => c.players.push(c.players[0]))).toBe("invalid");
  expect(check(c => c.players[1] = c.players[0])).toBe("invalid");
  expect(check(c => [c.players[0].leg, c.players[1].leg] = [2, 1])).toBe("invalid");
  expect(check(c => c.players[0].number = 2)).toBe("invalid");
  expect(check(c => c.players[3].status = "missing")).toBe("invalid");
  expect(check(c => Object.assign(c.standings[1], { leg: 2 }))).toBe("invalid");
});

it.each(["lineup", "players", "standings"] as const)("G1 %s の長さが正しくても空き要素は拒否する", key => {
  const { match, lineup, candidate } = fixture(-1, -2);
  const rows = key === "lineup" ? lineup : candidate[key];
  delete rows[0];
  expect(checkFixedRelayResult(match, lineup, candidate)).toBe("invalid");
});

it("G2 補正を各区間で引き、確認待ちを除き、交代だけを一度加える", () => {
  const { candidate, check } = fixture(-1, -2);
  expect(candidate.players[1]).toMatchObject({ elapsedMs: 118449, correctionMs: 50, cumulativeMs: 122399 });
  expect(check()).toBe("valid");
  expect(check(c => c.players[0].elapsedMs = 1000)).toBe("invalid");
  expect(check(c => c.players[1].correctionMs = 0)).toBe("invalid");
  for (const delta of [-3000, 3000, 500, 600]) {
    const timeMs = 122399 + delta;
    expect(check(c => {
      c.players[1].cumulativeMs = timeMs;
      Object.assign(c.standings[0], { timeMs });
    })).toBe("invalid");
  }
  expect(check(c => Object.assign(c.standings[0], { timeMs: 122999 }))).toBe("invalid");
});

it("G2 実到着が締切の1ms前なら確認が遅れても完走、同時刻と直後は未完走", () => {
  const { candidate, check } = fixture(-1, 0, 1);
  expect(candidate.standings.map(s => s.status)).toEqual(["finished", "dnf", "dnf"]);
  expect(check()).toBe("valid");
  for (const i of [1, 2]) {
    expect(check(c => c.players[2 * i + 1].elapsedMs = 118450)).toBe("invalid");
    expect(check(c => c.standings[i] = { ...c.standings[0], team: c.standings[i].team })).toBe("invalid");
  }
});

it("G3 2チームの引き分けと3チームの同時優勝を区別し、次は3位にする", () => {
  const duel = fixture(-2, -2);
  expect(duel.check()).toBe("valid");
  expect(duel.check(c => c.winners.push("blue"))).toBe("invalid");
  const { check, candidate } = fixture(-2, -2, -1);
  expect(candidate.standings).toMatchObject([{ rank: 1 }, { rank: 1 }, { rank: 3 }]);
  expect(check()).toBe("valid");
  expect(check(c => Object.assign(c.standings[2], { rank: 2 }))).toBe("invalid");
  expect(check(c => c.winners[1] = "red")).toBe("invalid");
  expect(check(c => c.standings[1] = c.standings[0])).toBe("invalid");
});

it("G3 全チーム未完走は不成立で順位も勝者もない", () => {
  const { check } = fixture(0, undefined);
  expect(check()).toBe("void");
  expect(check(c => Object.assign(c.standings[0], { rank: 1 }))).toBe("invalid");
  expect(check(c => c.winners.push("white"))).toBe("invalid");
  expect(check(c => Object.assign(c, { status: "decided" }))).toBe("invalid");
});
