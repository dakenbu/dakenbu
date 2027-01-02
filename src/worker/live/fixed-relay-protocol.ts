import { z } from "zod";

const turn = { id: z.uuid(), leg: z.int().min(1).max(10) };
const submission = z.string().regex(/^[a-zA-Z0-9_-]{1,36}$/);
export const fixedRelayActions = [
  z.strictObject({ type: z.literal("fixed-echo"), probe: z.uuid() }),
  z.strictObject({ ...turn, type: z.literal("fixed-start") }),
  z.strictObject({ ...turn, type: z.literal("fixed-progress"), seq: z.int().nonnegative(), completed: z.int().min(0).max(20) }),
  z.strictObject({ ...turn, type: z.literal("fixed-submit"), submission,
    logs: z.array(z.tuple([z.int().min(1).max(300), z.boolean(), z.int().min(0).max(9999)])).max(21) }),
  z.strictObject({ ...turn, type: z.literal("fixed-withdraw"), reason: z.enum(["unable", "withdrawn"]) }),
] as const;
export const fixedInquiry = z.strictObject({ ...turn, type: z.literal("fixed-receipt"), submission });
export const fixedRelayInputs = [...fixedRelayActions, fixedInquiry] as const;
