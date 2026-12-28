import type { RecoveryAnchor, RecoveryEntry } from "./ports";
import { RESULT_LIFETIME } from "../../shared/tournament";
import { NOW, statement } from "./sql";

// A transfer can race deletion or redaction. Acknowledge only the exact
// event sent. Never clear a gap in response to an earlier successful append.
export async function transferRecovery(db: D1Database, ledger: { append(entry: RecoveryEntry): Promise<void> }) {
  const rows = await db.prepare(`SELECT seq,kind,recovery_key AS recoveryKey,at,expires_at AS expiresAt
    FROM tournament_recovery_outbox WHERE kind='gap' OR erase_by>${NOW} ORDER BY seq LIMIT 100`).all<RecoveryEntry>();
  let transferred = 0;
  for (const row of rows.results) {
    const entry: RecoveryEntry = row.kind === "gap" ? { seq: row.seq, kind: row.kind, at: row.at } : row;
    await ledger.append(entry);
    await statement(db, `DELETE FROM tournament_recovery_outbox WHERE seq=:seq AND kind=:kind AND at=:at`, entry).run();
    transferred++;
  }
  return transferred;
}

type RecoveryPage = { discarded: number; tail: number; gap: number; gapRevision: number; entries: RecoveryEntry[] };
type RecoveryReader = {
  readPage(after: number): Promise<RecoveryPage>;
  readAnchor(backupId: string): Promise<RecoveryAnchor | null>;
  readBaseline(): Promise<RecoveryAnchor | null>;
};
type Candidate = {
  id: string; ownerId: string; recoveryKey: string; openedAt: number | null;
  endedAt: number | null; expiresAt: number; settled: number;
};
export type RecoverySnapshot = {
  backupId: string; seq: number; capturedAt: number; clean: boolean; tournaments: Candidate[];
};

// Offline recovery only. Take the sequence and the eligibility facts in the
// very same D1 transaction. The recovery DO sees no owners, names or scores.
export async function recoverySnapshot(db: D1Database, backupId: string): Promise<RecoverySnapshot> {
  const [meta, records] = await db.batch([
    db.prepare(`SELECT seq,${NOW} AS capturedAt,
        NOT EXISTS(SELECT 1 FROM tournament_recovery_outbox)
        AND NOT EXISTS(SELECT 1 FROM tournament_erasures)
        AND NOT EXISTS(SELECT 1 FROM tournaments WHERE expires_at<=${NOW}) AS clean
      FROM tournament_recovery_cursor WHERE id=1`),
    db.prepare(`SELECT t.id,t.owner_id AS ownerId,t.recovery_key AS recoveryKey,
        t.opened_at AS openedAt,t.ended_at AS endedAt,t.expires_at AS expiresAt,
        NOT EXISTS (SELECT 1 FROM tournament_rooms WHERE tournament_id=t.id)
        AND EXISTS (SELECT 1 FROM tournament_matches WHERE tournament_id=t.id AND opened_at=t.opened_at)
        AND NOT EXISTS (SELECT 1 FROM tournament_matches WHERE tournament_id=t.id
          AND (outcome IS NULL OR closed_at IS NULL)) AS settled
      FROM tournaments t`),
  ]);
  const { seq, capturedAt, clean } = meta.results[0] as { seq: number; capturedAt: number; clean: number };
  return { backupId, seq, capturedAt, clean: !!clean, tournaments: records.results as Candidate[] };
}

function validBounds({ discarded, tail, gap, gapRevision }: RecoveryPage) {
  return [discarded, tail, gap, gapRevision].every(n => Number.isSafeInteger(n) && n >= 0) &&
    discarded <= tail && gap <= tail && gapRevision <= gap && (gap === 0) === (gapRevision === 0);
}

function sameBounds(a: RecoveryPage, b: RecoveryPage) {
  return a.discarded === b.discarded && a.tail === b.tail && a.gap === b.gap && a.gapRevision === b.gapRevision;
}

function sameAnchor(a: RecoveryAnchor, b: RecoveryAnchor | null) {
  return !!b && a.backupId === b.backupId && a.seq === b.seq && a.capturedAt === b.capturedAt &&
    a.gap === b.gap && a.gapRevision === b.gapRevision;
}

// Call with a new, immutable backup ID after transfers resume. Read the gap
// revision before the snapshot so a delayed redaction invalidates the write.
export async function establishRecoveryAnchor(
  db: D1Database, backupId: string,
  ledger: RecoveryReader & { anchor(record: RecoveryAnchor): Promise<void> },
) {
  try {
    const bounds = await ledger.readPage(0);
    if (!backupId || !validBounds(bounds)) return null;
    const snapshot = await recoverySnapshot(db, backupId);
    if (!snapshot.clean || bounds.tail !== snapshot.seq) return null;
    const anchor = { backupId, seq: snapshot.seq, capturedAt: snapshot.capturedAt,
      gap: bounds.gap, gapRevision: bounds.gapRevision };
    try {
      await ledger.anchor(anchor);
    } catch {
      // A reply can be lost after commit. Confirm this exact capture below
      // without taking a new snapshot or retrying the write.
    }
    if (!sameAnchor(anchor, await ledger.readAnchor(backupId)) ||
        !sameBounds(bounds, await ledger.readPage(bounds.tail))) return null;
    return snapshot;
  } catch {
    return null;
  }
}

// Only the independently registered backup may use the baseline sequence.
// Ordinary backups need a strictly later sequence and a nondecreasing clock.
// They may have pending transfers at capture; those must be complete at stop.
async function baselineFor(snapshot: RecoverySnapshot, ledger: RecoveryReader, page: RecoveryPage) {
  const anchor = await ledger.readBaseline();
  if (!anchor?.backupId || anchor.gap !== page.gap || anchor.gapRevision !== page.gapRevision ||
    !Number.isSafeInteger(anchor.seq) || anchor.seq < page.gap || anchor.seq > snapshot.seq ||
    !Number.isSafeInteger(anchor.capturedAt) || anchor.capturedAt > snapshot.capturedAt ||
    !sameAnchor(anchor, await ledger.readAnchor(anchor.backupId))) return null;
  if (anchor.backupId === snapshot.backupId) {
    if (!snapshot.clean || anchor.seq !== snapshot.seq || anchor.capturedAt !== snapshot.capturedAt) return null;
  } else if (snapshot.seq === anchor.seq || await ledger.readAnchor(snapshot.backupId)) return null;
  return anchor;
}

// The caller supplies the separately captured high-water mark of the stopped
// primary and the current set of valid owners, never values from the backup.
// Only these IDs may be copied to a clean store, without any room or login.
// Before permitting writes the restored store's cursor must be advanced to
// the returned floor. A null decision permits no publication at all.
export async function verifyRecovery(
  snapshot: RecoverySnapshot, ledger: RecoveryReader,
  stoppedAtSeq: number | null, owners: ReadonlySet<string>, now: number,
): Promise<{ ids: string[]; sequenceFloor: number } | null> {
  if (!snapshot.backupId || !Number.isSafeInteger(snapshot.seq) || snapshot.seq < 0 ||
      !Number.isSafeInteger(snapshot.capturedAt) || stoppedAtSeq === null ||
      !Number.isSafeInteger(stoppedAtSeq) || stoppedAtSeq < snapshot.seq ||
      !Number.isSafeInteger(now) || now < snapshot.capturedAt) return null;
  try {
    const bounds = await ledger.readPage(0);
    const { discarded, tail, gap, gapRevision } = bounds;
    if (!validBounds(bounds) || tail !== stoppedAtSeq || discarded > snapshot.seq || gap > snapshot.seq) return null;
    const anchor = gap ? await baselineFor(snapshot, ledger, bounds) : null;
    if (gap && !anchor) return null;
    const opened = new Map<string, Exclude<RecoveryEntry, { kind: "gap" }>>();
    const removed = new Set<string>();
    let cursor = discarded, lastGap = 0, gaps = 0;
    let page = bounds;
    while (cursor < tail) {
      if (!sameBounds(bounds, page) || !page.entries.length) return null;
      for (const event of page.entries) {
        if (event.seq !== ++cursor || event.seq > tail || !Number.isSafeInteger(event.at)) return null;
        if (event.kind === "gap") {
          if (!anchor || event.seq > gap || event.at > anchor.capturedAt) return null;
          lastGap = event.seq;
          gaps++;
        } else if (!event.recoveryKey || !Number.isSafeInteger(event.expiresAt)) return null;
        else if (event.kind === "open") {
          if (opened.has(event.recoveryKey)) return null;
          opened.set(event.recoveryKey, event);
        } else if (event.kind === "delete" || event.kind === "withdraw") removed.add(event.recoveryKey);
        else return null;
      }
      if (cursor < tail) page = await ledger.readPage(cursor);
    }
    // Recheck after the last page: a late gap can replace an event already
    // scanned without changing either the tail or the highest gap sequence.
    if ((gap > discarded && lastGap !== gap) || gaps > gapRevision || gaps + discarded < gapRevision) return null;
    const final = await ledger.readPage(tail);
    if (!sameBounds(bounds, final) || final.entries.length) return null;
    const ids = snapshot.tournaments.filter(t => {
      const event = opened.get(t.recoveryKey);
      return t.settled && t.endedAt !== null && t.openedAt !== null &&
        t.endedAt >= t.openedAt && t.endedAt <= snapshot.capturedAt && owners.has(t.ownerId) &&
        !removed.has(t.recoveryKey) && event && event.seq <= snapshot.seq && event.at === t.openedAt &&
        event.expiresAt === t.expiresAt && t.openedAt + RESULT_LIFETIME === t.expiresAt && now < t.expiresAt;
    }).map(t => t.id);
    return { ids, sequenceFloor: tail };
  } catch {
    return null;
  }
}
