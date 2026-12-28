import { TEMP_LIFETIME } from "../../shared/room-live";
import { TOURNAMENT_LIFETIME } from "../../shared/tournament";
import { NOW } from "./sql";

// The client supplies opaque UUIDs. A changed generation, target or proof
// must never turn a committed operation into a new request. Exact replays
// are recognized by the original state predicates, not by these receipts.
export const unusedOperation = `NOT EXISTS (
  SELECT 1 FROM tournament_open_operations
  WHERE tournament_id=:tournamentId AND operation_id IN (:operationId, 'live:'||:operationId)
)`;

// Place immediately after the guarded transition in the same D1 batch.
// Quota is handled by the room. This table imposes no tournament size cap.
export const rememberOpening = `INSERT INTO tournament_open_operations(tournament_id,operation_id)
  SELECT :tournamentId,:operationId WHERE changes()=1`;
export const rememberLiveOperation = `INSERT INTO tournament_open_operations(tournament_id,operation_id)
  SELECT :tournamentId,'live:'||:operationId WHERE changes()=1`;

export const forgetClosedOperations = `DELETE FROM tournament_open_operations
  WHERE tournament_id=:tournamentId AND operation_id LIKE 'live:%'
  AND NOT EXISTS (SELECT 1 FROM tournament_rooms WHERE tournament_id=:tournamentId)`;
export const forgetEndedOperations = `DELETE FROM tournament_open_operations
  WHERE tournament_id IN (
    SELECT id FROM tournaments WHERE ended_at IS NOT NULL
  ) OR (operation_id NOT LIKE 'live:%' AND tournament_id IN (
    SELECT id FROM tournaments WHERE opened_at<${NOW}-${TOURNAMENT_LIFETIME - TEMP_LIFETIME}
  ))`;
