import { z } from "zod";
import { CUP_SIZES } from "../cup";
import { TEMP_PACKS } from "../room-live";
import { enabledForTournament, type TournamentInput, type TournamentCommand, type MatchInput } from "./index";
import { validMatchConfig } from "./settings";

const title = z.string().trim().min(1).max(80).refine(s => !/\p{Cc}/u.test(s));
const version = z.number().int().nonnegative();
const signupMinutes = z.int().min(1).max(60);

export const tournamentInput: z.ZodType<TournamentInput> = z.strictObject({
  name: title,
  organizerName: z.string().trim().min(1).max(40).refine(s => !/\p{Cc}/u.test(s)),
  scheduledAt: z.int().min(0).max(8_640_000_000_000_000).nullable(),
  loginRequired: z.boolean(),
});

export const matchInput: z.ZodType<MatchInput> = z.strictObject({
  name: title,
  packId: z.string().refine(id => TEMP_PACKS.some(pack => pack.id === id)),
  passcodeRequired: z.boolean(),
  config: z.union([
    z.strictObject({ mode: z.literal("cup"), size: z.literal(CUP_SIZES), signupMinutes, replySeconds: z.int() }),
    z.strictObject({
      mode: z.enum(["total", "wins", "relay", "series"]),
      teamCount: z.int().optional(), teamSize: z.int(), signupMinutes,
    }),
  ]).refine(validMatchConfig),
});

// The ordinary temporary rooms support all six formats. Keep tournament
// creation restricted until the remaining formats have passed integration.
const availableMatch = matchInput.refine(input => enabledForTournament(input.config));

export const tournamentCommand: z.ZodType<TournamentCommand> = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("edit"), version, input: tournamentInput }),
  z.strictObject({ op: z.literal("add"), listVersion: version, input: availableMatch }),
  z.strictObject({ op: z.literal("editMatch"), matchId: z.uuid(), version, input: availableMatch }),
  z.strictObject({ op: z.literal("remove"), matchId: z.uuid(), version, listVersion: version }),
  z.strictObject({ op: z.literal("reorder"), listVersion: version, matchIds: z.array(z.uuid()).refine(ids => new Set(ids).size === ids.length) }),
  z.strictObject({ op: z.literal("end"), listVersion: version, pendingCount: version }),
  z.strictObject({ op: z.literal("delete"), confirmed: z.literal(true) }),
]);
