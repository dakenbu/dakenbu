import { roomRound } from "../../shared/room-greeting";
import type { LivePack } from "../../shared/room-live";
import type { WordItem } from "../../shared/types";

export async function readPack(db: D1Database, roomId: string, packId: string): Promise<LivePack | null> {
  // Read the active flag, title and all prompts from one database snapshot.
  const { results } = await db.prepare(`SELECT p.title, w.id, w.display, w.reading, w.hint
    FROM word_packs p JOIN words w ON w.pack_id = p.id
    WHERE p.id = ?1 AND p.is_active = 1 AND (p.room_id IS NULL OR p.room_id = ?2)
    ORDER BY w.sort_order, w.id`).bind(packId, roomId).all<WordItem & { title: string }>();
  if (!results.length) return null;
  return {
    id: packId, title: results[0].title,
    words: results.map(({ id, display, reading, hint }) => ({ id, display, reading, hint })),
  };
}

export function freezePack(source: LivePack, now: number): LivePack {
  const { openingWord, words } = roomRound(source.id, source.words, now);
  return { ...source, words: [openingWord, ...words] };
}
