import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { WordItem, WordPackDetail, WordPackSummary } from "../../shared/types";
import * as schema from "./schema";

type Database = DrizzleD1Database<typeof schema>;
const { wordPacks: packs, words } = schema;

export function roomPackFilter(roomId: string) {
  return or(isNull(packs.roomId), eq(packs.roomId, roomId));
}

function activeRoomPackFilter(roomId: string) {
  return and(eq(packs.isActive, 1), roomPackFilter(roomId));
}

// Room entry and both rankings must choose the same default, even on a tie.
const packOrder = [desc(isNotNull(packs.roomId)), desc(packs.createdAt), sql`${packs}.rowid`];

export function rankingPacks(db: Database, roomId: string) {
  return db.select({ id: packs.id, title: packs.title }).from(packs)
    .where(activeRoomPackFilter(roomId)).orderBy(...packOrder);
}

function packSummary(pack: typeof packs.$inferSelect, wordCount: number): WordPackSummary {
  return {
    id: pack.id,
    roomId: pack.roomId,
    title: pack.title,
    description: pack.description,
    visibility: pack.visibility === "preset" || pack.visibility === "public" ? pack.visibility : "private",
    isActive: Boolean(pack.isActive),
    wordCount,
    createdAt: pack.createdAt,
  };
}

export async function roomPackSummaries(db: Database, roomId: string) {
  const rows = await db.select({
    pack: packs,
    wordCount: db.$count(words, eq(words.packId, packs.id)).as("wordCount"),
  }).from(packs).where(activeRoomPackFilter(roomId)).orderBy(...packOrder);
  return rows.map(({ pack, wordCount }) => packSummary(pack, wordCount));
}

// The editor also needs inactive packs, the full word list and its own ordering.
export async function roomPackDetails(db: Database, roomId: string): Promise<WordPackDetail[]> {
  const [packRows, wordRows] = await Promise.all([
    db.select().from(packs).where(roomPackFilter(roomId)).orderBy(desc(packs.createdAt)),
    db.select({ packId: words.packId, id: words.id, display: words.display, reading: words.reading, hint: words.hint })
      .from(words).innerJoin(packs, eq(words.packId, packs.id))
      .where(roomPackFilter(roomId)).orderBy(words.packId, words.sortOrder),
  ]);
  const byPack = new Map<string, WordItem[]>();
  for (const { packId, ...word } of wordRows) {
    const items = byPack.get(packId);
    if (items) items.push(word);
    else byPack.set(packId, [word]);
  }
  return packRows.map(pack => {
    const items = byPack.get(pack.id) ?? [];
    return { ...packSummary(pack, items.length), words: items };
  });
}
