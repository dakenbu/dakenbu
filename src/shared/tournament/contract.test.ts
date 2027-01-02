import { describe, expect, it } from "vitest";
import { deadlineExamples, matchExample, tournamentExample } from "./examples";
import { enabledForTournament, matchOutcomeLabel, tournamentDeadlines } from "./index";
import { matchStartDeadline } from "./settings";
import { matchInput, tournamentCommand, tournamentCreation, tournamentInput } from "./validation";

describe("大会と試合の契約", () => {
  it("accepts a bounded word count only on relays and shortens the signup window", () => {
    const config = { mode: "relay", teamCount: 2, teamSize: 10, wordsPerLeg: 20, signupMinutes: 60 } as const;
    expect(matchInput.parse({ ...matchExample, config }).config).toEqual(config);
    expect(enabledForTournament(config)).toBe(true);
    expect(matchStartDeadline(123, config)).toBe(569123);
    for (const bad of [
      ...[0, 1.1, 21, null, "10"].map(wordsPerLeg => ({ ...config, wordsPerLeg })),
      ...["total", "series", "wins"].map(mode => ({ ...config, mode })),
      { ...config, teamCount: 3 }, { mode: "cup", size: 4, signupMinutes: 5, replySeconds: 60, wordsPerLeg: 1 },
    ]) expect(matchInput.safeParse({ ...matchExample, config: bad }).success).toBe(false);
  });

  it("uses the same six start rules when adding and editing a match", () => {
    const openedAt = 1_800_000_000_123;
    for (const [config, expected] of deadlineExamples) {
      const input = { ...matchExample, config };
      expect(matchInput.parse(input)).toEqual(input);
      expect(matchStartDeadline(openedAt, config)).toBe(openedAt + expected);
      expect(tournamentCommand.safeParse({ op: "add", listVersion: 1, input }).success).toBe(true);
      expect(tournamentCommand.safeParse({op:"editMatch",matchId:crypto.randomUUID(),version:1,input}).success).toBe(true);
      for (const signupMinutes of [0, 1.5, 61]) {
        expect(matchInput.safeParse({ ...input, config: { ...config, signupMinutes } }).success).toBe(false);
      }
    }
    for (let signupMinutes=47; signupMinutes<=60; signupMinutes++) {
      const config = { mode: "series", teamSize: 2, signupMinutes } as const;
      expect(matchStartDeadline(0, config)).toBe(47 * 60_000 + (signupMinutes === 47 ? 0 : 42_000));
      expect(matchInput.parse({ ...matchExample, config }).config.signupMinutes).toBe(signupMinutes);
    }
  });

  it("requires an account check only on creation and keeps it outside settings", () => {
    const create = { expectedUserId: "a".repeat(128), input: tournamentExample };
    expect(tournamentCreation.parse(create)).toEqual(create);
    for (const expectedUserId of [undefined, null, "", 1, "a".repeat(129)]) {
      expect(tournamentCreation.safeParse({ ...create, expectedUserId }).success).toBe(false);
    }
    const edit = { op: "edit", version: 1, input: tournamentExample };
    expect(tournamentCommand.parse(edit)).toEqual(edit);
    const input = { ...tournamentExample, expectedUserId: "owner" };
    expect(tournamentCreation.safeParse({ ...create, input }).success).toBe(false);
    expect(tournamentCommand.safeParse({ ...edit, input }).success).toBe(false);
  });

  it("does not accept identities, secrets or client-supplied results in settings", () => {
    expect(tournamentInput.parse(tournamentExample)).toEqual(tournamentExample);
    for (const extra of [{ ownerId: "me" }, { passcode: "example" }, { result: {} }, { expiresAt: 0 }]) {
      expect(tournamentInput.safeParse({ ...tournamentExample, ...extra }).success).toBe(false);
      expect(matchInput.safeParse({ ...matchExample, ...extra }).success).toBe(false);
    }
    expect(matchInput.safeParse({ ...matchExample, packId: "custom" }).success).toBe(false);
  });

  it("derives deadlines from first opening and distinguishes all closing outcomes", () => {
    const day = 86_400_000;
    expect(tournamentDeadlines(1, null)).toEqual({ expiresAt: 1+90*day, endsAt: null, lastOpenAt: null });
    expect(tournamentDeadlines(1, 2)).toEqual({ expiresAt: 2+31*day, endsAt: 2+day, lastOpenAt: 2+day-62*60_000 });
    expect(new Set(Object.values(matchOutcomeLabel)).size).toBe(5);
  });
});
