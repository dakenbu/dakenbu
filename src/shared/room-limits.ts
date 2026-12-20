export const FREE_MAX_ROOMS = 5;
export const FREE_MAX_CUSTOM_PACKS = 30;

// Join, session start and score submission each have their own per-IP counter.
export const ROOM_IP_RATE = { limit: 60, windowMs: 60_000 } as const;
