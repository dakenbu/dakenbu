import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { WordItem, WordPackDetail, WordPackSummary } from "../../shared/types";
import { SCORE_RECOVERY_MS } from "../../shared/scoring";
import { type AccountLogin, loginBatch } from "../lib/auth";
import * as schema from "./schema";

type Database = DrizzleD1Database<typeof schema>;
const { wordPacks: packs, words } = schema;

export function roomPackFilter(roomId: string) {
  return or(isNull(packs.roomId), eq(packs.roomId, roomId));
}

export function activeRoomPackFilter(roomId: string) {
  return and(eq(packs.isActive, 1), roomPackFilter(roomId));
}

type PackWord = Pick<typeof words.$inferSelect, "display" | "reading" | "hint">;

// Every statement after the conditional write checks its new random version.
// A stale editor or a competing request at the pack limit cannot write words.
const saved = "EXISTS (SELECT 1 FROM word_packs WHERE id = ?1 AND edit_version = ?2)";

function insertWords(db: D1Database, packId: string, version: string, items: PackWord[]) {
  // One bound JSON array keeps even 200 words within D1's parameter limit.
  const rows = items.map(word => ({ ...word, id: crypto.randomUUID() }));
  return db.prepare(`INSERT INTO words (id, pack_id, display, reading, hint, sort_order)
    SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.display'),
      json_extract(value, '$.reading'), json_extract(value, '$.hint'), key
    FROM json_each(?3) WHERE ${saved}`).bind(packId, version, JSON.stringify(rows));
}

interface PackMetadata {
  title: string;
  description: string;
  isActive: boolean;
}

export async function createRoomPack(
  db: D1Database, roomId: string, packId: string, pack: PackMetadata & { words: PackWord[] }, limit: number | null,
  login: AccountLogin,
) {
  const version = crypto.randomUUID();
  const [created] = await loginBatch(db, [
    db.prepare(`INSERT INTO word_packs (id,room_id,title,description,visibility,is_active,created_at,edit_version)
      SELECT ?1,?2,?3,?4,'private',?5,?6,?7
      WHERE ?8 IS NULL OR (SELECT count(*) FROM word_packs WHERE room_id = ?2) < ?8`)
      .bind(packId, roomId, pack.title, pack.description, Number(pack.isActive), Date.now(), version, limit),
    insertWords(db, packId, version, pack.words),
  ], login);
  return created.meta.changes === 1;
}

export async function updateRoomPack(
  db: D1Database, roomId: string, packId: string, previousVersion: string, pack: PackMetadata,
  items: PackWord[] | undefined, login: AccountLogin,
) {
  const version = crypto.randomUUID();
  const update = db.prepare(`UPDATE word_packs SET title = ?1, description = ?2, is_active = ?3, edit_version = ?4
    WHERE id = ?5 AND room_id = ?6 AND edit_version = ?7`)
    .bind(pack.title, pack.description, Number(pack.isActive), version, packId, roomId, previousVersion);
  if (!items) return (await loginBatch(db, [update], login))[0].meta.changes === 1;

  // Capture the pre-edit words and replace them in the same transaction.
  // Repeated edits must never overwrite the version a session started with.
  const [updated] = await loginBatch(db, [
    update,
    db.prepare(`INSERT INTO play_session_words (session_id, words_json)
      SELECT id, (SELECT json_group_array(json_object('id', id, 'display', display, 'reading', reading))
                  FROM words WHERE pack_id = ?1)
      FROM play_sessions
      WHERE pack_id = ?1 AND room_id = ?3 AND consumed = 0 AND expires_at >= ?4 AND ${saved}
      ON CONFLICT(session_id) DO NOTHING`).bind(packId, version, roomId, Date.now()),
    db.prepare(`DELETE FROM words WHERE pack_id = ?1 AND ${saved}`).bind(packId, version),
    insertWords(db, packId, version, items),
  ], login);
  return updated.meta.changes === 1;
}

export async function sessionWords(db: D1Database, sessionId: string, packId: string) {
  // A single statement keeps the archive check and the current words consistent
  // even if the owner edits the pack during score submission.
  const { results } = await db.prepare(`
    SELECT id, display, reading FROM words
      WHERE pack_id = ?1 AND NOT EXISTS (SELECT 1 FROM play_session_words WHERE session_id = ?2)
    UNION ALL
    SELECT json_extract(value, '$.id'), json_extract(value, '$.display'), json_extract(value, '$.reading')
      FROM play_session_words, json_each(words_json) WHERE session_id = ?2
  `).bind(packId, sessionId).all<Pick<WordItem, "id" | "display" | "reading">>();
  return results;
}

// A new score or session doesn't advance the editor version. Check the
// confirmed loss and both score-submission windows in the DELETE itself.
export async function deleteRoomPack(
  db: D1Database, owner: string, room: string, pack: string, version: string, count: number,
  login: AccountLogin,
) {
  const now = Date.now();
  const owned = `id = ?1 AND room_id = ?2 AND EXISTS (
    SELECT 1 FROM rooms WHERE id = ?2 AND owner_id = ?3
  )`;
  const scores = "(SELECT COUNT(*) FROM scores WHERE room_id = ?2 AND pack_id = ?1)";
  const [deleted, current] = await loginBatch(db, [
    db.prepare(`DELETE FROM word_packs WHERE ${owned} AND edit_version = ?4 AND ${scores} = ?5
      AND NOT EXISTS (SELECT 1 FROM play_sessions WHERE pack_id = ?1
        AND ((consumed = 0 AND expires_at >= ?6) OR (consumed = 1 AND expires_at >= ?7)))
      RETURNING id`).bind(pack, room, owner, version, count, now, now - SCORE_RECOVERY_MS),
    db.prepare(`SELECT edit_version, ${scores} AS score_count FROM word_packs WHERE ${owned}`)
      .bind(pack, room, owner),
  ], login);
  if (deleted.results.length) return "deleted";
  const row = current.results[0] as { edit_version: string; score_count: number } | undefined;
  if (!row) return "missing";
  return row.edit_version === version && row.score_count === count ? "playing" : "changed";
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
  // The edit version and the words shown with it must describe the same save.
  const [packRows, wordRows] = await db.batch([
    db.select({
      pack: packs,
      scoreCount: db.$count(schema.scores, and(
        eq(schema.scores.roomId, roomId), eq(schema.scores.packId, packs.id),
      )).as("scoreCount"),
    }).from(packs).where(roomPackFilter(roomId)).orderBy(desc(packs.createdAt)),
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
  return packRows.map(({ pack, scoreCount }) => {
    const items = byPack.get(pack.id) ?? [];
    const confirm = pack.roomId ? { editVersion: pack.editVersion, scoreCount } : {};
    return { ...packSummary(pack, items.length), ...confirm, words: items };
  });
}
