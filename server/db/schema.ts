import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  boolean,
  integer,
  timestamp,
  uuid,
  uniqueIndex,
  index,
  pgEnum,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";
import type { BallotAnswers } from "../../shared/playoffBallot";

export const weekPhaseEnum = pgEnum("week_phase", [
  "preseason",
  "regular",
  "wildcard",
  "divisional",
  "conf",
  "superbowl",
]);

export const pickSideEnum = pgEnum("pick_side", ["favorite", "underdog"]);
export const favoriteSideEnum = pgEnum("favorite_side", ["home", "away"]);
export const atsResultEnum = pgEnum("ats_result", ["favorite", "underdog", "push"]);
export const gameStatusEnum = pgEnum("game_status", ["scheduled", "in_progress", "final"]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    username: text("username").notNull().unique(),
    /** Shown in UI; login still uses username. */
    displayName: text("display_name"),
    isAdmin: boolean("is_admin").notNull().default(false),
    /** Owner tier (grant/revoke admin, delete players, factory reset). Set only via SQL. */
    isSuperAdmin: boolean("is_super_admin").notNull().default(false),
    isBanned: boolean("is_banned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Login is case-insensitive, so usernames must be unique case-insensitively too.
  (t) => [uniqueIndex("users_username_lower_idx").on(sql`lower(${t.username})`)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const seasons = pgTable(
  "seasons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    year: integer("year").notNull(),
    label: text("label").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("seasons_year_idx").on(t.year)],
);

export const playoffBallots = pgTable(
  "playoff_ballots",
  {
    seasonId: uuid("season_id")
      .notNull()
      .references(() => seasons.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    standings: text("standings").$type<BallotAnswers["standings"]>().notNull(),
    scoring: text("scoring").$type<BallotAnswers["scoring"]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.seasonId, t.userId] }),
    check("playoff_ballots_standings_check", sql`${t.standings} in ('combined', 'separate')`),
    check("playoff_ballots_scoring_check", sql`${t.scoring} in ('points', 'confidence', 'weighted')`),
  ],
);

export const weeks = pgTable(
  "weeks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seasonId: uuid("season_id")
      .notNull()
      .references(() => seasons.id, { onDelete: "cascade" }),
    weekNumber: integer("week_number").notNull(),
    phase: weekPhaseEnum("phase").notNull().default("regular"),
    seasonType: integer("season_type").notNull().default(2),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("weeks_season_week_idx").on(t.seasonId, t.weekNumber, t.seasonType)],
);

export const games = pgTable(
  "games",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    weekId: uuid("week_id")
      .notNull()
      .references(() => weeks.id, { onDelete: "cascade" }),
    espnEventId: text("espn_event_id").notNull().unique(),
    awayTeam: text("away_team").notNull(),
    awayAbbrev: text("away_abbrev").notNull(),
    homeTeam: text("home_team").notNull(),
    homeAbbrev: text("home_abbrev").notNull(),
    awayRecord: text("away_record"),
    homeRecord: text("home_record"),
    kickoffAt: timestamp("kickoff_at", { withTimezone: true }).notNull(),
    /** Tenths of a point (3.5 → 35), despite the column name. */
    spread: integer("spread_cents"),
    favoriteSide: favoriteSideEnum("favorite_side"),
    oddsAway: integer("odds_away"),
    oddsHome: integer("odds_home"),
    atsResult: atsResultEnum("ats_result"),
    status: gameStatusEnum("status").notNull().default("scheduled"),
    awayScore: integer("away_score"),
    homeScore: integer("home_score"),
    period: integer("period"),
    displayClock: text("display_clock"),
    statusDetail: text("status_detail"),
    preOtAwayScore: integer("pre_ot_away_score"),
    preOtHomeScore: integer("pre_ot_home_score"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("games_week_id_idx").on(t.weekId)],
);

export const picks = pgTable(
  "picks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    pick: pickSideEnum("pick").notNull(),
    isConfidenceBet: boolean("is_confidence_bet").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("picks_user_game_idx").on(t.userId, t.gameId),
    index("picks_game_id_idx").on(t.gameId),
  ],
);

export const userBadges = pgTable(
  "user_badges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    badgeId: text("badge_id").notNull(),
    seasonType: integer("season_type"),
    /** Week-scoped awards use the real week; season_once uses 0 (SEASON_BADGE_WEEK). */
    weekNumber: integer("week_number").notNull().default(0),
    earnedAt: timestamp("earned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("user_badges_user_id_idx").on(t.userId),
    // One season_once badge per user (week_champion, no_show, …) — week_number = 0 sentinel.
    uniqueIndex("user_badges_season_once_idx")
      .on(t.userId, t.badgeId)
      .where(sql`${t.weekNumber} = 0`),
    // Same week badge at most once per user / season type / week.
    uniqueIndex("user_badges_unique_week_idx")
      .on(t.userId, t.badgeId, t.seasonType, t.weekNumber)
      .where(sql`${t.weekNumber} > 0`),
  ],
);

export const siteSettings = pgTable("site_settings", {
  id: integer("id").primaryKey().default(1),
  registrationOpen: boolean("registration_open").notNull().default(true),
  currentSeasonId: uuid("current_season_id").references(() => seasons.id),
  confidenceBetsPerWeek: integer("confidence_bets_per_week").notNull().default(5),
});

/**
 * Failed admin-unlock attempts, one row per user (user_id set) and one per client IP (ip set).
 * 5 failures inside 15 minutes lock that user / IP out of unlock for 15 minutes.
 */
export const adminUnlockAttempts = pgTable(
  "admin_unlock_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    ip: text("ip"),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    failures: integer("failures").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("admin_unlock_attempts_user_id_idx").on(t.userId),
    uniqueIndex("admin_unlock_attempts_ip_idx").on(t.ip),
  ],
);

export type User = typeof users.$inferSelect;
export type Game = typeof games.$inferSelect;
export type Pick = typeof picks.$inferSelect;
export type UserBadge = typeof userBadges.$inferSelect;
