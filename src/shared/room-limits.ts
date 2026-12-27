export const FREE_MAX_ROOMS = 5;
export const ROOM_CREATE_RECOVERY_MS = 24 * 60 * 60_000;
export const FREE_MAX_CUSTOM_PACKS = 30;
export const ROOM_PACK_LIMITS = { min: 3, max: 200 } as const;

// Join, session start and score submission each have their own per-IP counter.
export const ROOM_IP_RATE = { limit: 60, windowMs: 60_000 } as const;
