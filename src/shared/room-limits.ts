// Join, session start and score submission each have their own per-IP counter.
export const ROOM_IP_RATE = { limit: 60, windowMs: 60_000 } as const;
