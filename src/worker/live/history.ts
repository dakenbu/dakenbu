import type { LiveHistory } from "../../shared/room-live";
import { finishedRound, standings, type FinishedRound, type Viewer } from "./round";

const PAGE = 10;

// One SQLite database per normal room. The live state and its published
// results share the same storage / commit boundary. No D1 scoring side effects.
export function saveRound(storage: DurableObjectStorage, result: FinishedRound) {
  if (!result.saveHistory) return;
  const { sql, kv } = storage;
  if (!kv.get("hasHistory")) {
    sql.exec("CREATE TABLE IF NOT EXISTS live_results (at INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    sql.exec(`CREATE TABLE IF NOT EXISTS live_readers (
      member_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (member_id, at)
    ) WITHOUT ROWID`);
    kv.put("hasHistory", true);
  }
  // A room can only run one 60s round at a time. Replaying the transition
  // after an interruption writes the same immutable round and reader list.
  sql.exec("INSERT OR IGNORE INTO live_results (at, data) VALUES (?, ?)",
    result.revealedAt, JSON.stringify(finishedRound(result)));
  for (const player of result.players) {
    sql.exec("INSERT OR IGNORE INTO live_readers (member_id, at) VALUES (?, ?)", player.memberId, result.revealedAt);
  }
}

export function readHistory(storage: DurableObjectStorage, viewer: Viewer, before = Number.MAX_SAFE_INTEGER): LiveHistory {
  if (!storage.kv.get("hasHistory") || (!viewer.owner && !viewer.member)) return { results: [] };
  const { sql } = storage;
  const rows = viewer.owner
    ? sql.exec<{ data: string }>("SELECT data FROM live_results WHERE at < ? ORDER BY at DESC LIMIT ?", before, PAGE + 1)
    : sql.exec<{ data: string }>(`SELECT r.data FROM live_readers a JOIN live_results r ON r.at = a.at
        WHERE a.member_id = ? AND a.at < ? ORDER BY a.at DESC LIMIT ?`, viewer.member!.id, before, PAGE + 1);
  const results = rows.toArray().flatMap(row => {
    const view = standings(JSON.parse(row.data) as FinishedRound, viewer);
    return view ? [view] : [];
  });
  return { results: results.slice(0, PAGE), before: results.length > PAGE ? results[PAGE - 1].revealedAt : undefined };
}

export function destroyHistory(storage: DurableObjectStorage) {
  if (!storage.kv.get("hasHistory")) return;
  storage.sql.exec("DROP TABLE IF EXISTS live_readers");
  storage.sql.exec("DROP TABLE IF EXISTS live_results");
  storage.kv.delete("hasHistory");
}
