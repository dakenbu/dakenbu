import {
  TOURNAMENT_LIFETIME, type TournamentDetail, type TournamentMatch, type TournamentSummary,
} from "../../shared/tournament";
import { deadline, startDeadline } from "./conditions";
import type { Identity } from "./ports";
import { approved, authenticated, NOW, organizer, registerLogin, statement } from "./sql";

type SummaryRow = Omit<TournamentSummary, "loginRequired" | "status"> & {
  loginRequired: number;
  controlGeneration: number | null;
};
type MatchRow = Omit<TournamentMatch, "name" | "packId" | "passcodeRequired" | "config" | "result"> & {
  settings: string;
  result: string | null;
};
type ReadError = { code: "unauthenticated" | "approval-required" | "not-found" | "conflict" };
type List = { now: number; tournaments: TournamentSummary[] };
type Detail = { now: number; tournament: TournamentDetail };

const owned = `t.owner_id=:userId AND ${organizer} AND t.expires_at>${NOW}`;
const summaries = `SELECT t.id,t.name,t.organizer_name AS organizerName,t.scheduled_at AS scheduledAt,
    t.login_required AS loginRequired,t.version,t.list_version AS listVersion,t.generation,
    t.created_at AS createdAt,t.opened_at AS openedAt,t.ended_at AS endedAt,t.expires_at AS expiresAt,
    (SELECT count(*) FROM tournament_matches m WHERE m.tournament_id=t.id) AS matchCount,
    r.match_id AS currentMatch,r.control_generation AS controlGeneration,
    (SELECT json_extract(m.settings_json,'$.name') FROM tournament_matches m WHERE m.id=r.match_id) AS currentMatchName
  FROM tournaments t LEFT JOIN tournament_rooms r ON r.tournament_id=t.id
  WHERE ${owned} AND (:tournamentId IS NULL OR t.id=:tournamentId)
  ORDER BY t.created_at DESC,t.id`;

// A competing owner has the same view on every device. If the role is
// unknown, emit only the allowed summary until D1 confirms closure.
const matches = `SELECT m.id,m.settings_json AS settings,m.version,
    coalesce(r.generation,m.generation) AS generation,
    CASE WHEN m.closed_at IS NOT NULL THEN 'closed'
         WHEN r.phase='opening' THEN 'opening'
         WHEN m.opened_at IS NOT NULL THEN 'open' ELSE 'pending' END AS status,
    m.opened_at AS openedAt,m.closed_at AS closedAt,${startDeadline} AS startDeadline,
    m.outcome,m.reason,m.published_at AS publishedAt,r.control_generation AS controlGeneration,
    CASE WHEN r.phase='opening' OR m.closed_at IS NOT NULL THEN NULL
      WHEN ${deadline}<=${NOW} OR (r.phase='saving' AND r.check_at<=${NOW}) THEN 'checking'
      ELSE r.phase END AS phase,
    CASE WHEN m.outcome='completed' AND m.published_at IS NOT NULL THEN
      CASE WHEN m.closed_at IS NOT NULL OR r.owner_plays=0 THEN m.result_json
        WHEN json_extract(m.settings_json,'$.config.mode')='series' THEN
          CASE WHEN r.owner_awards=1 THEN json_remove(m.result_json,'$.players')
            ELSE json_remove(m.result_json,'$.players','$.awards') END
        WHEN json_extract(m.settings_json,'$.config.mode')='cup' THEN
          json_object('mode','cup','outcome','ranked','size',m.player_count,
            'rounds',json_extract(m.result_json,'$.rounds'),'ranks',json_extract(m.result_json,'$.ranks'))
        WHEN json_extract(m.settings_json,'$.config.mode')='relay' THEN
          json_remove(m.result_json,'$.players')
        WHEN json_extract(m.settings_json,'$.config.mode')='wins' THEN
          json_object('outcome',json_extract(m.result_json,'$.outcome'),
            'values',json_extract(m.result_json,'$.values'), 'pairs',json_extract(m.result_json,'$.pairs'))
        ELSE json_object('outcome',json_extract(m.result_json,'$.outcome'),
          'values',json_object('blue',json_extract(m.result_json,'$.values.blue'),
            'white',json_extract(m.result_json,'$.values.white')),
          'noRecord',json((SELECT json_group_array(team) FROM (SELECT 'blue' AS team UNION ALL SELECT 'white') sides
            WHERE NOT EXISTS (SELECT 1 FROM json_each(m.result_json,'$.players') p
              WHERE json_extract(p.value,'$.team')=sides.team AND json_extract(p.value,'$.status')='accepted')))) END
      ELSE NULL END AS result
  FROM tournament_matches m JOIN tournaments t ON t.id=m.tournament_id
  LEFT JOIN tournament_rooms r ON r.tournament_id=t.id AND r.match_id=m.id
    AND (r.generation=m.generation OR r.phase='opening')
  WHERE t.id=:tournamentId AND ${owned} ORDER BY m.position,m.id`;

function summary(row: SummaryRow, now: number): TournamentSummary {
  const { controlGeneration: _control, loginRequired, ...rest } = row;
  const automatic = row.openedAt === null ? null : row.openedAt + TOURNAMENT_LIFETIME;
  const endedAt = row.endedAt ?? (automatic !== null && automatic <= now ? automatic : null);
  return { ...rest, loginRequired: !!loginRequired, endedAt,
    status: endedAt !== null ? "ended" : row.openedAt !== null ? "active" : "draft" };
}

// Revalidate the exact objects returned after building the response, so a
// deletion, logout or handover committed between reads cannot be missed.
// No further async work may run between this primary read and sending JSON.
const permit = `SELECT ${NOW} AS now,${authenticated} AS signed,${approved(":userId")} AS permitted,
  NOT EXISTS (SELECT 1 FROM json_each(:versions) v
    LEFT JOIN tournaments t ON t.id=json_extract(v.value,'$.id')
    LEFT JOIN tournament_rooms r ON r.tournament_id=t.id
    WHERE t.id IS NULL OR t.owner_id<>:userId OR t.expires_at<=${NOW}
      OR t.generation<>json_extract(v.value,'$.generation')
      OR t.version<>json_extract(v.value,'$.version')
      OR t.list_version<>json_extract(v.value,'$.listVersion')
      OR r.match_id IS NOT json_extract(v.value,'$.currentMatch')
      OR r.control_generation IS NOT json_extract(v.value,'$.controlGeneration')) AS current`;

export function readOwned(db: D1Database, identity: Identity): Promise<List | ReadError>;
export function readOwned(db: D1Database, identity: Identity, tournamentId: string): Promise<Detail | ReadError>;
export async function readOwned(db: D1Database, identity: Identity, tournamentId: string | null = null) {
  const fields = { userId: identity.userId, ...identity.session, tournamentId };
  const [, rows, detail] = await db.batch([registerLogin, summaries, ...(tournamentId ? [matches] : [])]
    .map(query => statement(db, query, fields)));
  const raw = rows.results as SummaryRow[];
  const versions = raw.map(({ id, version, listVersion, generation, currentMatch, controlGeneration }) =>
    ({ id, version, listVersion, generation, currentMatch, controlGeneration }));
  const items = (detail?.results as MatchRow[] | undefined)?.map(({ settings, result, ...row }) => ({
    ...JSON.parse(settings), ...row, result: result === null ? null : JSON.parse(result),
  }));
  const allowed = await statement(db, permit, { ...fields, versions })
    .first<{ now: number; signed: number; permitted: number; current: number }>();
  if (!allowed?.signed) return { code: "unauthenticated" as const };
  if (!allowed.permitted) return { code: "approval-required" as const };
  if (!allowed.current) return { code: "conflict" as const };
  const now = allowed.now;
  if (!tournamentId) return { now, tournaments: raw.map(row => summary(row, now)) };
  if (!raw[0]) return { code: "not-found" as const };
  return { now, tournament: { ...summary(raw[0], now), matches: items ?? [] } };
}
