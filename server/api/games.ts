import type { HandlerEvent } from "@netlify/functions";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, ne, or } from "drizzle-orm";
import { withBackupScores } from "../backupScores";
import { getDb, hasDatabase, schema } from "../db";
import {
  syncEspnWeek,
  getGamesAndSyncRows,
  refreshScores,
  inScoreWindow,
  shouldSyncWeekOnRead,
  scoreDue,
  resolveActiveSeasonId,
} from "../espn/sync";
import { fetchScoreboard, resolveCurrentPickemsWeek, type ScoreboardResult } from "../../shared/espnClient";
import { toScoreRow, type GameScoresResponse, type GamesMetadata } from "../../shared/gameScores";
import type { GameData } from "../../shared/types";
import { buildWeekOptions, clampToAvailableWeek } from "../../shared/weekUtils";
import { HttpError } from "./errors";
import { json } from "./http";
import { parseWeekQuery } from "./policy";

// A stalled database must leave time to serve ESPN directly (or the rows already read).
async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Score request timed out")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

type LoadedGames = Omit<GamesMetadata, "slateVersion" | "snapshotAt"> & {
  games: GameData[];
  seasonYear?: number;
};

// Both representations share the same guarded read on a warm function.
const pending = new Map<string, ReturnType<typeof loadGames>>();

function readGames(event: HandlerEvent) {
  const { seasonType, week } = parseWeekQuery(event.queryStringParameters ?? {});
  const key = `${seasonType}-${week}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const request = loadGames(seasonType, week).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

export async function handleGames(event: HandlerEvent, compact: boolean) {
  const { data, cacheSource, snapshotAt } = await readGames(event);
  const { games, seasonYear, ...metadata } = data;
  // Include non-score fields so line, kickoff, and team metadata changes force a full reload.
  // Sort by ID to keep the version stable while games move around the scoreboard.
  const structuralFields = [...games].sort((a, b) => a.id.localeCompare(b.id)).map((g) => [
    g.id, g.espnEventId, g.awayTeam, g.awayAbbrev, g.homeTeam, g.homeAbbrev,
    g.awayRecord, g.homeRecord, g.kickoffAt, g.spread, g.favoriteSide, g.oddsAway, g.oddsHome, g.phase,
  ]);
  const slateVersion = createHash("sha256")
    .update(JSON.stringify([metadata.source, metadata.seasonType, metadata.week, structuralFields]))
    .digest("base64url").slice(0, 22);
  const info = { ...metadata, snapshotAt, slateVersion };
  const headers = { "X-Pickems-Source": cacheSource };
  if (compact) {
    const body: GameScoresResponse = { ...info, scores: games.map(toScoreRow) };
    return json(200, body, headers);
  }
  return json(200, { ...info, games, seasonYear }, headers);
}

async function loadGames(seasonType: number, week: number): Promise<{
  data: LoadedGames;
  cacheSource: string;
  snapshotAt: number;
}> {
  let stored: Awaited<ReturnType<typeof getGamesAndSyncRows>> | undefined;
  let board: ScoreboardResult | undefined;
  let bootstrap = false;
  if (hasDatabase()) {
    try {
      stored = await bounded(getGamesAndSyncRows(seasonType, week), 2000);
      if (!stored.games.length) {
        bootstrap = true;
        stored = await bounded(syncEspnWeek(seasonType, week, {
          readPath: true,
          oddsDeadlineMs: 3000,
          onBoard: (value) => { board = value; },
        }).then(() => getGamesAndSyncRows(seasonType, week)), 5000);
      } else if (await shouldSyncWeekOnRead(seasonType, week, stored.syncRows)) {
        const refreshed = await bounded(refreshScores(seasonType, week, stored.syncRows), 4000);
        if (refreshed.games.length) stored = refreshed;
      }
    } catch (err) {
      console.error("[games] read or refresh failed:", err);
    }

    if (stored?.games.length) {
      const { games, syncRows } = stored;
      const now = new Date();
      const active = syncRows.filter((row) => inScoreWindow(row, now.getTime()));
      // The oldest active observation exposes partial boards instead of claiming all games are fresh.
      const updatedAt = active.length
        ? Math.min(...active.map((r) => r.updatedAt.getTime()))
        : Math.max(...syncRows.map((r) => r.updatedAt.getTime()));
      const overdue = active.filter((r) => scoreDue(r, now.getTime()));
      const stale = overdue.length > 0;
      const scores = stale
        ? await withBackupScores(games, new Map(overdue.map((r) => [r.espnEventId, r.updatedAt.getTime()])))
        : games;
      return {
        data: { games: scores, seasonType, week, source: "db", updatedAt, stale },
        cacheSource: stale ? "db-fallback" : active.length ? "live" : "db",
        snapshotAt: now.getTime(),
      };
    }
  }

  try {
    // No second upstream attempt after a failed bootstrap. Never fan out to odds for scores.
    if (!bootstrap) board = await fetchScoreboard(seasonType, week, { withOddsFallback: false, timeoutMs: 3000 });
    if (board) {
      const snapshotAt = Date.now();
      return { data: { ...board, source: "espn", updatedAt: snapshotAt }, cacheSource: "espn", snapshotAt };
    }
  } catch (err) {
    console.error("[games] ESPN fallback failed:", err);
  }
  throw new HttpError(502, "Couldn't load games right now — try again shortly", "UPSTREAM_UNAVAILABLE");
}

/**
 * Current week from our own data when ESPN is unreachable: prefer an unfinished game in the last six
 * hours (including Monday night), then the next kickoff, then the latest populated week. Null when the DB has nothing.
 */
export async function currentWeekFromDb(now = new Date()): Promise<{ seasonType: number; week: number } | null> {
  const seasonId = await resolveActiveSeasonId();
  if (!seasonId) return null;
  const db = getDb();
  const pick = async (upcomingOnly: boolean) => {
    const [row] = await db
      .select({ seasonType: schema.weeks.seasonType, weekNumber: schema.weeks.weekNumber })
      .from(schema.games)
      .innerJoin(schema.weeks, eq(schema.games.weekId, schema.weeks.id))
      .where(
        upcomingOnly
          ? and(eq(schema.weeks.seasonId, seasonId), or(
              gt(schema.games.kickoffAt, now),
              and(ne(schema.games.status, "final"), gt(schema.games.kickoffAt, new Date(now.getTime() - 6 * 3600_000))),
            ))
          : eq(schema.weeks.seasonId, seasonId),
      )
      .orderBy(
        ...(upcomingOnly
          ? [asc(schema.weeks.seasonType), asc(schema.weeks.weekNumber)]
          : [desc(schema.weeks.seasonType), desc(schema.weeks.weekNumber)]),
      )
      .limit(1);
    return row ?? null;
  };
  const row = (await pick(true)) ?? (await pick(false));
  if (!row) return null;
  return clampToAvailableWeek(row.seasonType, row.weekNumber);
}

export async function handleCalendar(path: string, event: HandlerEvent) {
  if (path === "calendar/current" && event.httpMethod === "GET") {
    try {
      const current = await resolveCurrentPickemsWeek(new Date(), 2000);
      return json(200, current);
    } catch (err) {
      console.error("[calendar] ESPN current week failed, answering from DB:", err);
    }
    let fromDb: Awaited<ReturnType<typeof currentWeekFromDb>> = null;
    try {
      fromDb = await bounded(currentWeekFromDb(), 3000);
    } catch (err) {
      console.error("[calendar] DB current-week fallback failed:", err);
    }
    if (!fromDb) {
      throw new HttpError(503, "Couldn't determine the current week", "UPSTREAM_UNAVAILABLE");
    }
    // Marked so the router keeps this answer out of the CDN (see cacheHeadersFor).
    return json(200, { ...fromDb, source: "db" }, { "X-Pickems-Source": "db-fallback" });
  }
  if (path === "calendar" && event.httpMethod === "GET") {
    return json(200, { weeks: buildWeekOptions() });
  }
  return json(404, { error: "Not found", code: "NOT_FOUND" });
}
