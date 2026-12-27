-- Keep the acknowledgement independent of the room. An unanswered create
-- followed by deletion in another tab must not silently recreate the room.
CREATE TABLE room_creation_requests (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, request_hash)
);
--> statement-breakpoint
CREATE INDEX room_creation_requests_room ON room_creation_requests(room_id);
--> statement-breakpoint
CREATE INDEX room_creation_requests_age ON room_creation_requests(created_at);
