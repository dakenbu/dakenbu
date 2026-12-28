import type { ExchangeConfig, ExchangeEntry, ExchangePair, ExchangeRecord } from "./exchange";

// Hand-calculated inputs shared by rules, room and view tests. The expected
// results must not be derived from the production scoring or drawing logic.
export const sixPlayers: ExchangeEntry[] = [
  { memberId: "b1", name: "青1", team: "blue" },
  { memberId: "b2", name: "青2", team: "blue" },
  { memberId: "b3", name: "青3", team: "blue" },
  { memberId: "w1", name: "白1", team: "white" },
  { memberId: "w2", name: "白2", team: "white" },
  { memberId: "w3", name: "白3", team: "white" },
];
export const sixRecords = new Map<string, ExchangeRecord>([
  ["b1", { status: "accepted", score: 900 }], ["b2", { status: "accepted", score: 800 }],
  ["b3", { status: "accepted", score: 500 }], ["w1", { status: "accepted", score: 850 }],
  ["w2", { status: "accepted", score: 750 }], ["w3", { status: "accepted", score: 1000 }],
]);
export const sixDraw: ExchangePair[] = [
  { blue: "b1", white: "w1" }, { blue: "b2", white: "w2" }, { blue: "b3", white: "w3" },
];
export const sixConfig: ExchangeConfig = { mode: "total", teamSize: 3, signupMinutes: 60 };
export const sixExpected = {
  total: { outcome: "white", values: { blue: 2200, white: 2600 } },
  wins: { outcome: "blue", values: { blue: 2, white: 1 } },
} as const;
