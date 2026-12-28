import { DurableObject } from "cloudflare:workers";
import type { RecoveryAnchor, RecoveryEntry } from "../tournament/ports";

// Separate SQLite namespace. Never roll it back with the application D1.
// Only server-side RPC is exported. There is no route for reading or
// updating recovery data in the application.
export class TournamentLedger extends DurableObject {
  private readonly sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec("CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL, recovery_key TEXT, expires_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS bounds(id INTEGER PRIMARY KEY, discarded INTEGER NOT NULL, tail INTEGER NOT NULL, last_gap INTEGER NOT NULL, gap_revision INTEGER NOT NULL)");
    this.sql.exec("INSERT OR IGNORE INTO bounds VALUES (1,0,0,0,0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS anchors(backup_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, captured_at INTEGER NOT NULL, gap INTEGER NOT NULL, gap_revision INTEGER NOT NULL)");
    this.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_baseline_per_gap ON anchors(gap_revision) WHERE gap>0");
  }

  private bounds() {
    return this.sql.exec<{ discarded: number; tail: number; gap: number; gapRevision: number }>(
      "SELECT discarded,tail,last_gap AS gap,gap_revision AS gapRevision FROM bounds WHERE id=1").one();
  }

  async append(entry: RecoveryEntry) {
    const { seq, kind, at } = entry;
    const key = kind === "gap" ? null : entry.recoveryKey;
    const expires = kind === "gap" ? null : entry.expiresAt;
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(at) ||
      (kind !== "gap" && (!["open","delete","withdraw"].includes(kind) || !key || !Number.isSafeInteger(expires)))) {
      throw new Error("Invalid tournament event");
    }
    this.ctx.storage.transactionSync(() => {
      const { discarded, tail } = this.bounds();
      if (seq <= discarded || seq > tail + 1) throw new Error("Unexpected tournament sequence");
      if (seq <= tail) {
        const found = this.sql.exec("SELECT kind,at,recovery_key,expires_at FROM events WHERE seq=?", seq).one();
        // A transfer can finish after its acknowledgement was lost and
        // D1 already redacted the waiting copy. Gaps always take precedence.
        if (found.kind === "gap") return;
        if (kind === "gap") {
          this.sql.exec("UPDATE events SET kind='gap',at=?,recovery_key=NULL,expires_at=NULL WHERE seq=?", at, seq);
          // A late redaction below last_gap still invalidates every earlier
          // baseline. Replaying the same redaction above never advances it.
          this.sql.exec("UPDATE bounds SET last_gap=max(last_gap,?),gap_revision=gap_revision+1", seq);
          return;
        }
        if (found.kind !== kind || found.at !== at || found.recovery_key !== key || found.expires_at !== expires) {
          throw new Error("Conflicting tournament event");
        }
        return;
      }
      this.sql.exec("INSERT INTO events(seq,kind,at,recovery_key,expires_at) VALUES (?,?,?,?,?)", seq, kind, at, key, expires);
      this.sql.exec("UPDATE bounds SET tail=?,last_gap=max(last_gap,?),gap_revision=gap_revision+?",
        seq, kind === "gap" ? seq : 0, kind === "gap" ? 1 : 0);
    });
  }

  // Bind a new, independently verified clean backup to the ledger.
  // This RPC does not take backups or make an eligibility decision.
  async anchor(record: RecoveryAnchor) {
    const { tail, gap, gapRevision } = this.bounds();
    const { backupId, seq, capturedAt } = record;
    if (!backupId || !Number.isSafeInteger(capturedAt) || seq !== tail || record.gap !== gap ||
      record.gapRevision !== gapRevision ||
      this.sql.exec("SELECT 1 FROM events WHERE at>? LIMIT 1", capturedAt).toArray().length) {
      throw new Error("Invalid recovery baseline");
    }
    // Never attach the same gap revision to a second backup, even at the
    // same sequence and time. Only an exact replay may confirm a lost reply.
    const row = this.sql.exec(`INSERT INTO anchors VALUES(?,?,?,?,?)
      ON CONFLICT(backup_id) DO UPDATE SET backup_id=excluded.backup_id
      WHERE seq=excluded.seq AND gap=excluded.gap AND captured_at=excluded.captured_at
        AND gap_revision=excluded.gap_revision RETURNING seq`,
      backupId, seq, capturedAt, gap, gapRevision).toArray();
    if (!row.length) throw new Error("Conflicting recovery baseline");
  }

  async readAnchor(backupId: string): Promise<RecoveryAnchor | null> {
    return this.sql.exec<RecoveryAnchor>(`SELECT backup_id AS backupId,seq,captured_at AS capturedAt,gap,
      gap_revision AS gapRevision FROM anchors WHERE backup_id=?`, backupId).toArray()[0] ?? null;
  }

  async readBaseline(): Promise<RecoveryAnchor | null> {
    return this.sql.exec<RecoveryAnchor>(`SELECT backup_id AS backupId,seq,captured_at AS capturedAt,gap,
      anchors.gap_revision AS gapRevision FROM anchors JOIN bounds ON bounds.id=1
      WHERE gap>0 AND gap=last_gap AND anchors.gap_revision=bounds.gap_revision`).toArray()[0] ?? null;
  }

  // Only in a stopped environment, after independently verifying that
  // the affected backups have been retired. No user-facing call site.
  async discardThrough(seq: number) {
    this.ctx.storage.transactionSync(() => {
      const { discarded, tail } = this.bounds();
      if (!Number.isSafeInteger(seq) || seq < discarded || seq > tail ||
        this.sql.exec("SELECT 1 FROM events WHERE seq<=? AND expires_at>? LIMIT 1", seq, Date.now()).toArray().length) {
        throw new Error("Recovery history still required");
      }
      this.sql.exec("DELETE FROM events WHERE seq<=?", seq);
      // Later backups still depend on the current gap's proof even when
      // the event prefix and the original backup have been retired.
      this.sql.exec("DELETE FROM anchors WHERE seq<=? AND (gap=0 OR gap_revision<>(SELECT gap_revision FROM bounds WHERE id=1))", seq);
      this.sql.exec("UPDATE bounds SET discarded=?", seq);
    });
  }

  // Read only after stopping writes. Every page includes both limits so
  // that an incomplete/changing copy cannot pass as a consistent history.
  async readPage(after: number) {
    const limits = this.bounds();
    if (!Number.isSafeInteger(after) || (after !== 0 && after < limits.discarded) || after > limits.tail) {
      throw new Error("Invalid tournament history cursor");
    }
    const entries = this.sql.exec("SELECT seq,kind,at,recovery_key AS recoveryKey,expires_at AS expiresAt FROM events WHERE seq>? ORDER BY seq LIMIT 256", after)
      .toArray().map(r => r.kind === "gap" ? { seq: r.seq, kind: r.kind, at: r.at } : r);
    return { ...limits, entries: entries as RecoveryEntry[] };
  }
}
