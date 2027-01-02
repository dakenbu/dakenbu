import { expect, it } from "vitest";
import { FIXED_RELAY_DEFAULTS } from "../../shared/fixed-relay";
import { fixedStanding } from "./fixed-standing";

function valid(raw: number, status: string, leg = 2) {
  const runner = (number: number) => ({ name: String(number), number,
    team: number <= 2 ? "blue" : "white", leg: number % 2 || 2 });
  const reason = ["missing", "rejected", "not-called"].includes(status) ? "timeout" : status;
  return fixedStanding.safeParse({
    mode: "fixed-relay", outcome: "ranked", revision: "preset-word-typing-v1", startsAt: 0, deadline: 123000,
    config: { ...FIXED_RELAY_DEFAULTS, teamSize: 2, wordsPerLeg: 1 },
    players: [
      leg === 1 ? { ...runner(1), status } :
        { ...runner(1), status: "accepted", elapsedMs: raw - 40, cumulativeMs: raw - 40, correctionMs: 40 },
      { ...runner(2), status: leg === 1 ? "not-called" : status },
      { ...runner(3), status: "accepted", elapsedMs: 500, cumulativeMs: 500, correctionMs: 0 },
      { ...runner(4), status: "accepted", elapsedMs: 500, cumulativeMs: 4000, correctionMs: 0 },
    ],
    standings: [{ team: "blue", status: "dnf", reason, leg },
      { team: "white", status: "finished", rank: 1, timeMs: 4000 }], winners: ["white"],
  }).success;
}

it.each(["absent", "withdrawn", "unable", "missing", "rejected"])(
  "requires enough actual time for handoff before %s", status => {
    expect(valid(119999, status)).toBe(true);
    expect(valid(120000, status)).toBe(false);
  });

it("allows an uncalled timeout only after a previous leg", () => {
  expect(valid(120000, "not-called")).toBe(true);
  expect(valid(0, "missing", 1)).toBe(true);
  expect(valid(0, "not-called", 1)).toBe(false);
});
