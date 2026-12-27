import { VISIT_PAGES } from "../../shared/traffic";
import { integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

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
  plan: text("plan").notNull().default("free"),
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
