import { VISIT_PAGES } from "../../shared/traffic";
import { integer, primaryKey, real, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

export const visitCampaigns = sqliteTable("visit_campaigns", {
  code: text("code").primaryKey(),
  page: text("page", { enum: VISIT_PAGES }).notNull(),
  startsAt: integer("starts_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const homeVisits = sqliteTable("home_visits", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at").notNull(),
  page: text("page", { enum: VISIT_PAGES }).notNull().default("home"),
  device: text("device").notNull(),
  source: text("source").notNull(),
  stage: integer("stage").notNull().default(0),
  campaign: text("campaign"),
});

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  googleSub: text("google_sub").unique(),
  emailVerifiedAt: integer("email_verified_at"),
  loginGeneration: integer("login_generation").notNull().default(0),
  plan: text("plan").notNull().default("free"),
  createdAt: integer("created_at").notNull(),
});

export const passwordResetLinks = sqliteTable("password_reset_links", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  generation: integer("generation").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  operationId: text("operation_id"),
});

export const passwordResetRequests = sqliteTable("password_reset_requests", {
  requestId: text("request_id").primaryKey(),
  addressHash: text("address_hash").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const pendingRegistrations = sqliteTable("pending_registrations", {
  tokenHash: text("token_hash").primaryKey(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const rateLimits = sqliteTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: integer("reset_at").notNull(),
});

export const rooms = sqliteTable("rooms", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  passcodeHash: text("passcode_hash"),
  rankingApiKeyHash: text("ranking_api_key_hash"),
  notifyConfigJson: text("notify_config_json").notNull(),
  notificationVersion: text("notification_version").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const roomCreationRequests = sqliteTable("room_creation_requests", {
  ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  requestHash: text("request_hash").notNull(),
  roomId: text("room_id").references(() => rooms.id, { onDelete: "set null" }),
  createdAt: integer("created_at").notNull(),
}, t => [primaryKey({ columns: [t.ownerId, t.requestHash] })]);

export const roomWebhooks = sqliteTable("room_webhooks", {
  id: text("id").primaryKey(),
  roomId: text("room_id")
    .notNull()
    .unique()
    .references(() => rooms.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // "slack" | "discord" | "teams" | "teams_bot"
  encryptedUrl: text("encrypted_url").notNull(),
  urlHint: text("url_hint").notNull(),
  channelLabel: text("channel_label"),
  workspaceName: text("workspace_name"),
  externalTargetId: text("external_target_id"),
  enabled: integer("enabled").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const teamsLinkCodes = sqliteTable("teams_link_codes", {
  code: text("code").primaryKey(),
  notificationVersion: text("notification_version"),
  roomId: text("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at").notNull(),
  consumedAt: integer("consumed_at"),
  createdAt: integer("created_at").notNull(),
});

export const wordPacks = sqliteTable("word_packs", {
  id: text("id").primaryKey(),
  roomId: text("room_id").references(() => rooms.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  visibility: text("visibility").notNull().default("private"), // "preset" | "private" | "public"
  isActive: integer("is_active").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  editVersion: text("edit_version").notNull().default(""),
});

export const words = sqliteTable("words", {
  id: text("id").primaryKey(),
  packId: text("pack_id")
    .notNull()
    .references(() => wordPacks.id, { onDelete: "cascade" }),
  display: text("display").notNull(),
  reading: text("reading").notNull(),
  hint: text("hint"),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const roomLiveLogins = sqliteTable("room_live_logins", {
  loginKey: text("login_key").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  expiresAt: integer("expires_at").notNull(),
});

export const roomLiveConnections = sqliteTable("room_live_connections", {
  loginKey: text("login_key").notNull().references(() => roomLiveLogins.loginKey, { onDelete: "cascade" }),
  roomId: text("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
}, table => [primaryKey({ columns: [table.loginKey, table.roomId] })]);

export const roomMembers = sqliteTable("room_members", {
  id: text("id").primaryKey(),
  roomId: text("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  anonymousToken: text("anonymous_token").notNull().unique(),
  nickname: text("nickname").notNull(),
  nicknameRevision: integer("nickname_revision").notNull().default(0),
  firstPlayStartedAt: integer("first_play_started_at"),
  createdAt: integer("created_at").notNull(),
});

export const roomTrainingPasses = sqliteTable("room_training_passes", {
  memberId: text("member_id").notNull().references(() => roomMembers.id, { onDelete: "cascade" }),
  examId: text("exam_id").notNull(),
  guided: integer("guided", { mode: "boolean" }).notNull(),
}, table => [primaryKey({ columns: [table.memberId, table.examId] })]);

export const playSessions = sqliteTable("play_sessions", {
  id: text("id").primaryKey(),
  roomId: text("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  memberId: text("member_id")
    .notNull()
    .references(() => roomMembers.id, { onDelete: "cascade" }),
  packId: text("pack_id")
    .notNull()
    .references(() => wordPacks.id, { onDelete: "cascade" }),
  startedAt: integer("started_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  consumed: integer("consumed").notNull().default(0),
});

export const playSessionWords = sqliteTable("play_session_words", {
  sessionId: text("session_id").primaryKey().references(() => playSessions.id, { onDelete: "cascade" }),
  wordsJson: text("words_json").notNull(),
});

export const scores = sqliteTable("scores", {
  id: text("id").primaryKey(),
  roomId: text("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  memberId: text("member_id")
    .notNull()
    .references(() => roomMembers.id, { onDelete: "cascade" }),
  packId: text("pack_id")
    .notNull()
    .references(() => wordPacks.id, { onDelete: "cascade" }),
  score: integer("score").notNull(),
  keysPerSec: real("keys_per_sec").notNull(),
  accuracy: real("accuracy").notNull(),
  correctKeys: integer("correct_keys").notNull(),
  missKeys: integer("miss_keys").notNull(),
  completedWords: integer("completed_words").notNull(),
  weekKey: text("week_key").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const notificationLogs = sqliteTable("notification_logs", {
  id: text("id").primaryKey(),
  roomId: text("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  memberId: text("member_id"),
  packId: text("pack_id"),
  eventType: text("event_type").notNull(),
  dayKey: text("day_key").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const openPlayers = sqliteTable("open_players", {
  id: text("id").primaryKey(),
  playerToken: text("player_token").notNull().unique(),
  nickname: text("nickname").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

const openMethod = () => text("method", { enum: ["roman", "kana"] }).notNull().default("roman");

export const openPlaySessions = sqliteTable("open_play_sessions", {
  method: openMethod(),
  revision: text("revision"),
  firstWordId: text("first_word_id"),
  registeredAt: integer("registered_at"),
  seed: integer("seed"),
  id: text("id").primaryKey(),
  topic: text("topic").notNull(),
  startedAt: integer("started_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  consumed: integer("consumed").notNull().default(0),
});

export const openScores = sqliteTable("open_scores", {
  method: openMethod(),
  id: text("id").primaryKey(),
  topic: text("topic").notNull(),
  playerId: text("player_id")
    .notNull()
    .references(() => openPlayers.id, { onDelete: "cascade" }),
  score: integer("score").notNull(),
  keysPerSec: real("keys_per_sec").notNull(),
  accuracy: real("accuracy").notNull(),
  correctKeys: integer("correct_keys").notNull(),
  missKeys: integer("miss_keys").notNull(),
  completedWords: integer("completed_words").notNull(),
  weekKey: text("week_key").notNull(),
  createdAt: integer("created_at").notNull(),
});

// A guarded withdrawal deletes this row by FK in the same transaction.
export const accountWithdrawalGuard = sqliteTable("account_withdrawal_guard", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  operationId: text("operation_id").notNull(),
});

export const tournamentOrganizers = sqliteTable("tournament_organizers", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  applicationId: text("application_id").notNull().unique(),
  status: text("status", { enum: ["pending", "approved", "rejected", "withdrawn", "revoked"] }).notNull(),
  purpose: text("purpose"),
  requestedAt: integer("requested_at").notNull(),
  decidedAt: integer("decided_at"),
});

// Tournament records share a single official result per match. Operational
// login links live only while a room is open, apart from pending revocations.
export const tournaments = sqliteTable("tournaments", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  recoveryKey: text("recovery_key").notNull().unique(),
  name: text("name").notNull(),
  organizerName: text("organizer_name").notNull(),
  scheduledAt: integer("scheduled_at"),
  loginRequired: integer("login_required").notNull(),
  version: integer("version").notNull().default(1),
  listVersion: integer("list_version").notNull().default(1),
  generation: integer("generation").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  openedAt: integer("opened_at"),
  endedAt: integer("ended_at"),
  expiresAt: integer("expires_at").notNull(),
});

export const tournamentOpenOperations = sqliteTable("tournament_open_operations", {
  tournamentId: text("tournament_id").notNull().references(() => tournaments.id, { onDelete: "cascade" }),
  operationId: text("operation_id").notNull(),
}, table => [primaryKey({ columns: [table.tournamentId, table.operationId] })]);

export const tournamentMatches = sqliteTable("tournament_matches", {
  id: text("id").primaryKey(),
  tournamentId: text("tournament_id").notNull().references(() => tournaments.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  settingsJson: text("settings_json").notNull(),
  signupMs: integer("signup_ms").notNull(),
  playerCount: integer("player_count").notNull(),
  version: integer("version").notNull().default(1),
  generation: integer("generation"),
  openedAt: integer("opened_at"),
  startDeadline: integer("start_deadline"),
  publishedAt: integer("published_at"),
  closedAt: integer("closed_at"),
  outcome: text("outcome", { enum: ["unplayed", "expired", "cancelled", "void", "completed"] }),
  reason: text("reason"),
  resultJson: text("result_json"),
  closeOperation: text("close_operation"),
}, table => [unique().on(table.tournamentId, table.generation)]);

export const tournamentRooms = sqliteTable("tournament_rooms", {
  tournamentId: text("tournament_id").primaryKey().references(() => tournaments.id, { onDelete: "cascade" }),
  matchId: text("match_id").notNull().unique().references(() => tournamentMatches.id, { onDelete: "no action" }),
  generation: integer("generation").notNull(),
  version: integer("version").notNull(),
  matchVersion: integer("match_version").notNull(),
  openOperation: text("open_operation").notNull().unique(),
  reservedUntil: integer("reserved_until").notNull(),
  phase: text("phase", { enum: ["opening", "lobby", "playing", "break", "saving", "failed", "published"] }).notNull(),
  controlGeneration: integer("control_generation").notNull().default(1),
  controlOperation: text("control_operation"),
  loginKey: text("login_key"),
  proofHash: text("proof_hash"),
  loginExpires: integer("login_expires"),
  presenceSeq: integer("presence_seq").notNull().default(0),
  absentAt: integer("absent_at"),
  roomDeadline: integer("room_deadline"),
  startedAt: integer("started_at"),
  ownerPlays: integer("owner_plays"),
  roundNumber: integer("round_number").notNull().default(1),
  breakAt: integer("break_at"),
  ownerAwards: integer("owner_awards").notNull().default(0),
  rosterVersion: integer("roster_version"),
  connectionVersion: integer("connection_version"),
  progressSeq: integer("progress_seq").notNull().default(0),
  progressOperation: text("progress_operation"),
  attempt: integer("attempt").notNull().default(0),
  checkAt: integer("check_at"),
  choice: integer("choice").notNull().default(0),
});

export const tournamentConnections = sqliteTable("tournament_connections", {
  tournamentId: text("tournament_id").notNull().references(() => tournamentRooms.tournamentId, { onDelete: "cascade" }),
  generation: integer("generation").notNull(),
  loginKey: text("login_key").notNull().references(() => roomLiveLogins.loginKey, { onDelete: "cascade" }),
  expiresAt: integer("expires_at").notNull(),
}, table => [primaryKey({ columns: [table.tournamentId, table.generation, table.loginKey] })]);

export const tournamentRevocations = sqliteTable("tournament_revocations", {
  tournamentId: text("tournament_id").notNull().references(() => tournamentRooms.tournamentId, { onDelete: "cascade" }),
  generation: integer("generation").notNull(),
  loginKey: text("login_key").notNull(),
  expiresAt: integer("expires_at").notNull(),
}, table => [primaryKey({ columns: [table.tournamentId, table.generation, table.loginKey] })]);

export const tournamentErasures = sqliteTable("tournament_erasures", {
  tournamentId: text("tournament_id").primaryKey(),
  generation: integer("generation").notNull(),
  eraseBy: integer("erase_by").notNull(),
});

export const tournamentRecoveryCursor = sqliteTable("tournament_recovery_cursor", {
  id: integer("id").primaryKey(),
  seq: integer("seq").notNull(),
});

export const tournamentRecoveryOutbox = sqliteTable("tournament_recovery_outbox", {
  seq: integer("seq").primaryKey(),
  kind: text("kind", { enum: ["open", "delete", "withdraw", "gap"] }).notNull(),
  recoveryKey: text("recovery_key"),
  at: integer("at").notNull(),
  expiresAt: integer("expires_at"),
  eraseBy: integer("erase_by"),
}, table => [unique().on(table.recoveryKey, table.kind)]);
