-- The owner's form covers both the event preferences and the destination.
-- Bump its version on every connection path, including OAuth and Teams.
ALTER TABLE rooms ADD COLUMN notification_version TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
-- Outstanding codes without a captured version require a fresh connection.
ALTER TABLE teams_link_codes ADD COLUMN notification_version TEXT;
--> statement-breakpoint
CREATE TRIGGER room_hook_connected AFTER INSERT ON room_webhooks
BEGIN
  UPDATE rooms SET notification_version = lower(hex(randomblob(16))) WHERE id = NEW.room_id;
END;
--> statement-breakpoint
CREATE TRIGGER room_hook_changed AFTER UPDATE ON room_webhooks
BEGIN
  UPDATE rooms SET notification_version = lower(hex(randomblob(16))) WHERE id = NEW.room_id;
END;
--> statement-breakpoint
CREATE TRIGGER room_hook_removed AFTER DELETE ON room_webhooks
BEGIN
  UPDATE rooms SET notification_version = lower(hex(randomblob(16))) WHERE id = OLD.room_id;
END;
--> statement-breakpoint
-- Cover direct event changes made during a rolling deployment too.
CREATE TRIGGER room_events_changed AFTER UPDATE OF notify_config_json ON rooms
WHEN NEW.notification_version = OLD.notification_version AND NEW.notify_config_json <> OLD.notify_config_json
BEGIN
  UPDATE rooms SET notification_version = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
