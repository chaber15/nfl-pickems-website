import { isPostponed } from "./gameStatus";
import type { GameData } from "./types";

export interface GamesMetadata {
  seasonType: number;
  week: number;
  source: "db" | "espn";
  updatedAt: number;
  snapshotAt: number;
  slateVersion: string;
  stale?: boolean;
}

// The extra metadata is optional on the full endpoint for cached responses from older deployments.
export type GamesResponse = Pick<GamesMetadata, "source"> & Partial<Omit<GamesMetadata, "source">> & { games: GameData[] };

type ScoreRow = [
  id: string,
  status: GameData["status"],
  awayScore: number | null,
  homeScore: number | null,
  period: number | null,
  displayClock: string | null,
  statusDetail: string | null,
  atsResult: GameData["atsResult"],
  preOtAwayScore: number | null,
  preOtHomeScore: number | null,
];

export interface GameScoresResponse extends GamesMetadata {
  scores: ScoreRow[];
}

export function toScoreRow(game: GameData): ScoreRow {
  return [game.id, game.status, game.awayScore ?? null, game.homeScore ?? null,
    game.period ?? null, game.displayClock ?? null, game.statusDetail ?? null,
    game.atsResult, game.preOtAwayScore ?? null, game.preOtHomeScore ?? null];
}

const nullableNumber = (value: unknown) => value === null || Number.isFinite(value);
const nullableText = (value: unknown) => value === null || typeof value === "string";

function isScoreRow(row: unknown): row is ScoreRow {
  if (!Array.isArray(row) || row.length !== 10) return false;
  const [id, status, away, home, period, clock, detail, ats, preOtAway, preOtHome] = row;
  return typeof id === "string" && ["scheduled", "in_progress", "final"].includes(status) &&
    [away, home, period, preOtAway, preOtHome].every(nullableNumber) &&
    nullableText(clock) && nullableText(detail) && [null, "favorite", "underdog", "push"].includes(ats);
}

/** Apply a complete snapshot by ID. Any incompatible response requires a fresh full slate. */
export function applyGameScores(
  games: readonly GameData[],
  slateVersion: string,
  response: GameScoresResponse,
): GameData[] | null {
  if (!response || response.slateVersion !== slateVersion ||
      (response.source !== "db" && response.source !== "espn") ||
      !Number.isFinite(response.updatedAt) || !Number.isFinite(response.snapshotAt) ||
      (response.stale !== undefined && typeof response.stale !== "boolean") ||
      !Array.isArray(response.scores) || response.scores.length !== games.length) return null;

  const byId = new Map<string, ScoreRow>();
  for (const row of response.scores) {
    if (!isScoreRow(row) || byId.has(row[0])) return null;
    byId.set(row[0], row);
  }

  const updated: GameData[] = [];
  for (const game of games) {
    const row = byId.get(game.id);
    if (!row || game.seasonType !== response.seasonType || game.weekNumber !== response.week) return null;
    byId.delete(game.id);
    const [, status, away, home, period, displayClock, statusDetail, atsResult, preOtAwayScore, preOtHomeScore] = row;
    updated.push({ ...game, status, awayScore: away ?? undefined, homeScore: home ?? undefined,
      period, displayClock, statusDetail, atsResult, preOtAwayScore, preOtHomeScore });
  }
  return updated;
}

/** A fallback observation can fill in scores, but should never erase a known result. */
export function preserveFallbackScores(previous: readonly GameData[], incoming: GameData[]): GameData[] {
  const byId = new Map(previous.map((game) => [game.id, game]));
  return incoming.map((game) => {
    const old = byId.get(game.id);
    if (!old || old.homeAbbrev !== game.homeAbbrev || old.awayAbbrev !== game.awayAbbrev) return game;
    const regressedStatus = (old.status === "final" && game.status !== "final") ||
      (old.status === "in_progress" && game.status === "scheduled" && !isPostponed(game));
    const missingScore = game.status !== "scheduled" &&
      ((old.awayScore != null && game.awayScore == null) || (old.homeScore != null && game.homeScore == null));
    const regressedScore = game.status === "in_progress" &&
      ((game.awayScore != null && old.awayScore != null && old.awayScore > game.awayScore) ||
       (game.homeScore != null && old.homeScore != null && old.homeScore > game.homeScore));
    if (!regressedStatus && !missingScore && !regressedScore) return game;
    const sameLine = old.spread === game.spread && old.favoriteSide === game.favoriteSide;
    return { ...game, status: old.status, awayScore: old.awayScore, homeScore: old.homeScore,
      period: old.period, displayClock: old.displayClock, statusDetail: old.statusDetail,
      atsResult: sameLine ? old.atsResult : null, preOtAwayScore: old.preOtAwayScore, preOtHomeScore: old.preOtHomeScore };
  });
}
