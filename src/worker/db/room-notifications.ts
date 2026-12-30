import type { WebhookProvider } from "../../shared/types";
import { type AccountLogin, loginBatch } from "../lib/auth";

export type HookChange =
  | { kind: "replace"; enabled: boolean; provider: WebhookProvider; encryptedUrl: string; urlHint: string;
      channelLabel?: string | null; workspaceName?: string | null }
  | { kind: "toggle"; enabled: boolean }
  | { kind: "remove" };

// A batch rolls back on SQL errors, not on a stale update matching zero rows.
// Use a fresh version as a guard on the second write. The webhook triggers
// advance the version again when the destination itself changes.
export async function saveRoomNotifications(
  db: D1Database, roomId: string, ownerId: string, version: string, config: string | null, hook?: HookChange,
  login?: AccountLogin,
) {
  const next = crypto.randomUUID();
  const statements = [
    db.prepare(`UPDATE rooms SET notification_version = ?2, notify_config_json = COALESCE(?3, notify_config_json)
      WHERE id = ?1 AND owner_id = ?4 AND notification_version = ?5 RETURNING id`)
      .bind(roomId, next, config, ownerId, version),
  ];
  const saved = "EXISTS (SELECT 1 FROM rooms WHERE id = ?1 AND notification_version = ?2)";
  const now = Date.now();
  if (hook?.kind === "replace") {
    statements.push(db.prepare(`INSERT INTO room_webhooks
      (room_id, id, provider, encrypted_url, url_hint, enabled, created_at, updated_at, channel_label, workspace_name)
      SELECT ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10 WHERE ${saved}
      ON CONFLICT(room_id) DO UPDATE SET provider = excluded.provider,
        encrypted_url = excluded.encrypted_url, url_hint = excluded.url_hint,
        enabled = excluded.enabled, updated_at = excluded.updated_at,
        channel_label = excluded.channel_label, workspace_name = excluded.workspace_name, external_target_id = NULL`)
      .bind(roomId, next, crypto.randomUUID(), hook.provider, hook.encryptedUrl, hook.urlHint, Number(hook.enabled),
        now, hook.channelLabel ?? null, hook.workspaceName ?? null));
  } else if (hook?.kind === "toggle") {
    statements.push(db.prepare(`UPDATE room_webhooks SET enabled = ?3, updated_at = ?4
      WHERE room_id = ?1 AND ${saved}`).bind(roomId, next, Number(hook.enabled), now));
  } else if (hook?.kind === "remove") {
    statements.push(db.prepare(`DELETE FROM room_webhooks WHERE room_id = ?1 AND ${saved}`).bind(roomId, next));
  }
  const [updated] = await loginBatch(db, statements, login);
  return updated.results.length === 1;
}
