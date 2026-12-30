// Shared by contract, persistence, room and browser tests only.
import type { MatchConfig, MatchInput, TotalResult, TournamentInput } from "./index";
import type { LiveReply, LiveScope } from "./live";

export const tournamentExample: TournamentInput = {
  name: "冬の交流戦", organizerName: "打鍵部", scheduledAt: null, loginRequired: true,
};
export const matchExample: MatchInput = {
  name: "第1試合", packId: "preset-ja-daily", passcodeRequired: false,
  config: { mode: "total", teamSize: 2, signupMinutes: 60 },
};
export const scopeExample: LiveScope = {
  tournamentId: "345f7afb-623b-4b42-b629-8084ff4bc2e6", matchId: "56a06117-6871-4bb9-a614-26a85d9debf7", generation: 1,
};
export const repliesExample = {
  accepted: { status: "opened", ...scopeExample, controlGeneration: 1 },
  rejected: { status: "denied", reason: "expired" },
  unknown: { status: "pending", retryMs: 5000 },
} satisfies Record<string, LiveReply>;
export const resultExample: TotalResult = {
  outcome: "blue", values: { blue: 900, white: 800 },
  players: [
    { number: 1, name: "葵", team: "blue", status: "accepted", score: 700 },
    { number: 2, name: "茜", team: "white", status: "accepted", score: 800 },
    { number: 3, name: "楓", team: "blue", status: "accepted", score: 200 },
    { number: 4, name: "若葉", team: "white", status: "missing" },
  ],
};

export const deadlineExamples: [MatchConfig, number][] = [
  [{ mode: "total", teamSize: 2, signupMinutes: 60 }, 3_600_000],
  [{ mode: "wins", teamSize: 10, signupMinutes: 1 }, 60_000],
  [{ mode: "relay", teamSize: 10, signupMinutes: 60 }, 3_600_000 - 10_000 - 9 * 63_000],
  [{ mode: "relay", teamSize: 2, teamCount: 10, signupMinutes: 60 }, 3_600_000 - 10_000 - 63_000],
  [{ mode: "cup", size: 16, signupMinutes: 24, replySeconds: 300 }, 1_440_000],
  [{ mode: "series", teamSize: 2, signupMinutes: 60 }, 47 * 60_000 + 42_000],
];
