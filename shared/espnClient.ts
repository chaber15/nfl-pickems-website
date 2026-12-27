import type { GameData } from "./types";
import { computeAtsResult, parseAmericanOdds } from "./scoring";
import { sortGamesLiveFirstThenChronological } from "./gameOrder";
import { clockStoppageFromDetail, isPeriodBreak, parseClockToSeconds } from "./liveClock";
import { clampToAvailableWeek, isAfterTuesdayNoonEt, nextAvailableWeek, phaseFor } from "./weekUtils";

const SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";
const ODDS_URL = "https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/events";

/** Every ESPN request is aborted after this long so a slow ESPN can't eat the function budget. */
export const ESPN_FETCH_TIMEOUT_MS = 5000;
/** Parallel odds fallback lookups per scoreboard. */
const ODDS_FALLBACK_CONCURRENCY = 4;

interface EspnTeam {
  homeAway: "home" | "away";
  team?: {
    displayName?: string;
    abbreviation?: string;
  };
  score?: string | number;
  records?: Array<{
    type?: string;
    summary?: string;
  }>;
}

interface EspnOddsBlock {
  spread?: number | string;
  details?: string;
  awayTeamOdds?: EspnSideOdds;
  homeTeamOdds?: EspnSideOdds;
}

interface EspnSideOdds {
  favorite?: boolean;
  moneyLine?: number;
  spreadOdds?: number;
  close?: {
    spread?: { american?: string };
    moneyLine?: { american?: string };
  };
  current?: {
    spread?: { american?: string };
    moneyLine?: { american?: string };
  };
}

interface EspnLastPlay {
  type?: { text?: string };
  text?: string;
  scoringPlay?: boolean;
  scoreValue?: number;
  period?: { number?: number };
  clock?: { displayValue?: string };
}

interface EspnEvent {
  id: string;
  date: string;
  competitions?: Array<{
    id: string;
    date: string;
    competitors?: EspnTeam[];
    odds?: EspnOddsBlock[];
    situation?: { lastPlay?: EspnLastPlay };
    status?: {
      period?: number;
      displayClock?: string;
      type?: {
        name?: string;
        completed?: boolean;
        state?: string;
        shortDetail?: string;
        detail?: string;
        description?: string;
      };
    };
  }>;
  season?: { type?: number };
  week?: { number?: number };
}

interface EspnScoreboard {
  events?: EspnEvent[];
  season?: { type?: number; year?: number };
  week?: { number?: number };
}

export interface ScoreboardResult {
  games: GameData[];
  seasonType: number;
  week: number;
  seasonYear: number;
}

export interface ScoreboardOptions {
  /** Shorter deadline for interactive requests with a stored fallback. */
  timeoutMs?: number;
  /** Look up juice via the odds API when the scoreboard embed is incomplete (default true). */
  withOddsFallback?: boolean;
  /**
   * Called once (before any odds lookups) with every event on the board; returns event ids
   * whose odds fallback should be skipped (e.g. past line lock with a complete stored line).
   */
  skipOddsFallback?: (
    events: Array<{ eventId: string; kickoffAt: string }>,
  ) => Promise<Set<string>> | Set<string>;
  /**
   * Total budget (ms, measured from the start of the scoreboard request) for odds-fallback
   * lookups; once spent, remaining events skip the fallback and keep their embedded odds.
   */
  oddsDeadlineMs?: number;
}

/** fetch + JSON with an AbortController timeout covering headers and body. */
async function fetchJson<T>(url: string, label: string, timeoutMs = ESPN_FETCH_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`${label} failed: ${res.status}`);
    return (await res.json()) as T;
  } catch (err) {
    if (controller.signal.aborted) throw new Error(`${label} timed out after ${timeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Run `fn` over `items` with at most `limit` in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** NFL season year (year of that season’s Week 1), not necessarily the calendar year. */
export function seasonYearFromScoreboard(
  data: Pick<EspnScoreboard, "season">,
  seasonType: number,
  fallbackDate = new Date(),
): number {
  const fromEspn = data.season?.year;
  if (fromEspn != null && fromEspn >= 2000 && fromEspn <= 2100) return fromEspn;

  // Jan–February: regular season / playoffs still belong to the prior NFL year
  const y = fallbackDate.getFullYear();
  const m = fallbackDate.getMonth();
  if (m <= 1 && (seasonType === 2 || seasonType === 3)) return y - 1;
  return y;
}

const LIVE_STATUS_NAMES = new Set([
  "STATUS_IN_PROGRESS",
  "STATUS_HALFTIME",
  "STATUS_END_PERIOD",
  "STATUS_END_OF_PERIOD",
  "STATUS_OVERTIME",
  "STATUS_FIRST_HALF",
  "STATUS_SECOND_HALF",
]);

/** Games that were not (fully) played — never final, never graded. */
const NOT_PLAYED_STATUS_NAMES = new Set([
  "STATUS_POSTPONED",
  "STATUS_CANCELED",
  "STATUS_CANCELLED",
  "STATUS_SUSPENDED",
]);

const DELAY_STATUS_NAMES = new Set(["STATUS_DELAYED", "STATUS_RAIN_DELAY"]);

/**
 * Final only when ESPN says so explicitly (`completed` or STATUS_FINAL*, which covers
 * "Final/OT" — ESPN keeps name STATUS_FINAL for OT). `state === "post"` alone is NOT final:
 * postponed / canceled games also report "post".
 */
export function mapStatus(
  name?: string,
  completed?: boolean,
  state?: string,
): GameData["status"] {
  if (name != null && NOT_PLAYED_STATUS_NAMES.has(name)) return "scheduled";
  if (completed === true || (name != null && name.startsWith("STATUS_FINAL"))) return "final";
  if (name != null && DELAY_STATUS_NAMES.has(name)) return state === "in" ? "in_progress" : "scheduled";
  if (state === "in" || (name != null && LIVE_STATUS_NAMES.has(name))) return "in_progress";
  return "scheduled";
}

const OT_PATTERN = /\bOT\b|\bovertime\b/i;
const SCORING_PLAY_TYPES = new Set([
  "touchdown",
  "passing touchdown",
  "rushing touchdown",
  "receiving touchdown",
  "kickoff return touchdown",
  "punt return touchdown",
  "interception return touchdown",
  "fumble return touchdown",
  "fumble recovery touchdown",
  "field goal good",
  "extra point good",
  "safety",
]);

function liveStatusDetail(
  name?: string,
  period?: number | null,
  shortDetail?: string,
  description?: string,
  detail?: string,
): string | null {
  if (name === "STATUS_HALFTIME") return "Halftime";
  if (name === "STATUS_END_PERIOD" || name === "STATUS_END_OF_PERIOD") {
    if (period === 2) return "Halftime";
    if (period != null && period >= 5) return "End of OT";
    if (period != null) return `End of Q${period}`;
    return shortDetail ?? detail ?? description ?? "End of period";
  }
  const reported = [shortDetail, detail, description];
  const periodBreak = reported.find(isPeriodBreak);
  if (periodBreak) {
    if (/half[ -]?time/i.test(periodBreak)) return "Halftime";
    return periodBreak.slice(periodBreak.search(/\bend of\b/i));
  }
  if (name === "STATUS_OVERTIME" || (period ?? 0) >= 5 || reported.some((text) => OT_PATTERN.test(text ?? ""))) return "OT";
  return shortDetail ?? description ?? null;
}

function prettyStatusName(name: string): string {
  const s = name.replace(/^STATUS_/, "").replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** statusDetail label; postponed / canceled / delayed keep ESPN's text so the UI can show it. */
export function statusDetailFor(
  name: string | undefined,
  state: string | undefined,
  period: number | null,
  shortDetail?: string,
  description?: string,
  detail?: string,
): string | null {
  const notPlayed =
    (name != null && NOT_PLAYED_STATUS_NAMES.has(name)) ||
    (name != null && DELAY_STATUS_NAMES.has(name) && state !== "in");
  if (notPlayed) {
    return description?.trim() || shortDetail?.trim() || prettyStatusName(name!);
  }
  return liveStatusDetail(name, period, shortDetail, description, detail);
}

/** Infer a stoppage from the last play already on the scoreboard. */
function lastPlayStoppage(play: EspnLastPlay | undefined, period: number | null, displayClock: string | null): string | null {
  if (!play || (period != null && play.period?.number != null && play.period.number !== period)) return null;
  const seconds = parseClockToSeconds(displayClock);
  const playSeconds = parseClockToSeconds(play.clock?.displayValue);
  if (playSeconds != null && seconds != null && playSeconds !== seconds) return null;

  const type = typeof play.type?.text === "string" ? play.type.text.trim() : "";
  const text = typeof play.text === "string" ? play.text.trim() : "";
  const explicit = clockStoppageFromDetail(type) ?? clockStoppageFromDetail(text);
  if (explicit === "Review") {
    return /\b(?:confirmed|stands|upheld|overturned|reversed|completed)\b/i.test(text) ? null : "Review";
  }
  if (explicit === "Timeout" || explicit === "Injury timeout" || explicit === "Two-minute warning" ||
      explicit === "Delay") return explicit;
  if (/^time[ -]?out\b/i.test(text)) return "Timeout";
  if (/^(?:the )?(?:referee|replay official) is reviewing\b/i.test(text)) return "Review";

  // The ruling and clock restart can differ when a play includes a penalty or reversal.
  if (/penalty/i.test(type) || /\b(?:penalty|no play|overturned|reversed|nullified|negated)\b/i.test(text)) return null;
  const scoringText = /,\s*(?:touchdown|safety)[.!]$/i.test(text) || /\b(?:field goal|extra point) is good(?:[.,!]|$)/i.test(text);
  if (play.scoringPlay === true || (typeof play.scoreValue === "number" && play.scoreValue > 0) || explicit === "Scoring play" ||
      SCORING_PLAY_TYPES.has(type.toLowerCase()) || scoringText) return "Scoring play";
  if (explicit === "Incomplete pass" || /^(?:qb )?spike$/i.test(type) ||
      ((!type || /^pass$/i.test(type)) && /\b(?:pass incomplete|spiked the ball to stop the clock)\b/i.test(text))) return "Incomplete pass";

  // A runner going out of bounds holds the clock until the snap only late in a half.
  if (seconds != null && ((period === 2 && seconds <= 120) || (period === 4 && seconds < 300)) &&
      /^(?:rush|run|pass reception|pass completion)$/i.test(type) &&
      /\b(?:ran|pushed|forced|stepped|went) (?:ob|out of bounds) at\b/i.test(text) &&
      !/\b(?:fumbles?|fumbled|forward progress)\b/i.test(text)) return "Out of bounds";
  return null;
}

/** Finite number or null (ESPN sometimes sends "" / "-" / garbage). */
function finiteOrNull(value: unknown): number | null {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

function parseScore(value: unknown): number | undefined {
  const n = finiteOrNull(value);
  return n != null && n >= 0 ? Math.round(n) : undefined;
}

/** Spread juice / vig only — never moneyline. Used for confidence P/L units. */
function extractSpreadJuice(side: EspnSideOdds | undefined): number | null {
  if (!side) return null;
  return (
    parseAmericanOdds(side.current?.spread?.american) ??
    parseAmericanOdds(side.close?.spread?.american) ??
    parseAmericanOdds(side.spreadOdds)
  );
}

const PICKEM_DETAILS = /^\s*(EVEN|PK|PICK)/i;

export function extractOdds(oddsBlock: EspnOddsBlock | undefined): {
  spread: number | null;
  favoriteSide: "home" | "away" | null;
  oddsAway: number | null;
  oddsHome: number | null;
} {
  if (!oddsBlock) {
    return { spread: null, favoriteSide: null, oddsAway: null, oddsHome: null };
  }

  // ESPN's spread is from the home team's perspective: -5.5 = home favored, +2.5 = away favored.
  let rawSpread = finiteOrNull(oddsBlock.spread);
  if (rawSpread == null && oddsBlock.details && PICKEM_DETAILS.test(oddsBlock.details)) rawSpread = 0;

  let favoriteSide: "home" | "away" | null = null;
  if (oddsBlock.homeTeamOdds?.favorite) favoriteSide = "home";
  else if (oddsBlock.awayTeamOdds?.favorite) favoriteSide = "away";
  if (favoriteSide == null && rawSpread != null) {
    // Pick'em (0): home is the nominal favorite so picks are allowed and grading is straight-up.
    if (Math.abs(rawSpread) < 0.001) favoriteSide = "home";
    else favoriteSide = rawSpread < 0 ? "home" : "away";
  }

  return {
    spread: rawSpread != null ? Math.abs(rawSpread) : null,
    favoriteSide,
    oddsAway: extractSpreadJuice(oddsBlock.awayTeamOdds),
    oddsHome: extractSpreadJuice(oddsBlock.homeTeamOdds),
  };
}

async function fetchOddsFallback(eventId: string, competitionId: string, deadline: number | null): Promise<EspnOddsBlock | null> {
  const remaining = () => deadline == null ? ESPN_FETCH_TIMEOUT_MS : Math.min(ESPN_FETCH_TIMEOUT_MS, deadline - Date.now());
  try {
    const data = await fetchJson<{ items?: Array<EspnOddsBlock & { $ref?: string }> }>(
      `${ODDS_URL}/${eventId}/competitions/${competitionId}/odds`,
      "ESPN odds",
      remaining(),
    );
    const item = data.items?.[0];
    if (!item) return null;
    // List payload often already includes full odds; prefer that over fragile $ref fetches.
    if (item.awayTeamOdds || item.homeTeamOdds || item.spread != null) {
      return item;
    }
    const ref = item.$ref?.replace(/^http:\/\//, "https://");
    if (!ref || remaining() <= 0) return null;
    return await fetchJson<EspnOddsBlock>(ref, "ESPN odds detail", remaining());
  } catch {
    return null;
  }
}

function extractTeamRecord(competitor: EspnTeam): string | null {
  const records = competitor.records;
  if (!records?.length) return null;
  const total = records.find((r) => r.type === "total") ?? records[0];
  const summary = total?.summary?.trim();
  return summary || null;
}

/** Parse one ESPN event; returns null (skip) for malformed events instead of throwing. */
export function parseEvent(event: EspnEvent, oddsBlock?: EspnOddsBlock | null): GameData | null {
  const comp = event?.competitions?.[0];
  if (!event?.id || !comp || !Array.isArray(comp.competitors)) return null;

  const home = comp.competitors.find((c) => c?.homeAway === "home");
  const away = comp.competitors.find((c) => c?.homeAway === "away");
  if (!home?.team?.displayName || !away?.team?.displayName) return null;

  const kickoffAt = comp.date || event.date;
  if (!kickoffAt || !Number.isFinite(Date.parse(kickoffAt))) return null;

  const embeddedOdds = comp.odds?.[0];
  // Prefer the caller-supplied block (often the odds API with juice) over scoreboard embeds.
  const odds = extractOdds(oddsBlock ?? embeddedOdds ?? undefined);
  const seasonType = event.season?.type ?? 1;
  const weekNumber = event.week?.number ?? 1;
  const statusType = comp.status?.type;
  const statusName = statusType?.name;
  const period = finiteOrNull(comp.status?.period);
  const displayClock = typeof comp.status?.displayClock === "string" ? comp.status.displayClock : null;
  const status = mapStatus(statusName, statusType?.completed, statusType?.state);
  let statusDetail = statusDetailFor(
    statusName, statusType?.state, period, statusType?.shortDetail, statusType?.description, statusType?.detail,
  );
  if (status === "in_progress" && !isPeriodBreak(statusDetail)) {
    const stoppage = [statusName && prettyStatusName(statusName), statusType?.shortDetail, statusType?.detail, statusType?.description]
      .map(clockStoppageFromDetail)
      .find(Boolean) ?? (statusName == null || LIVE_STATUS_NAMES.has(statusName)
        ? lastPlayStoppage(comp.situation?.lastPlay, period, displayClock)
        : null);
    if (stoppage) statusDetail = statusDetail === "OT" ? `OT · ${stoppage}` : stoppage;
  }

  const game: GameData = {
    id: event.id,
    espnEventId: event.id,
    awayTeam: away.team.displayName,
    awayAbbrev: away.team.abbreviation ?? away.team.displayName,
    homeTeam: home.team.displayName,
    homeAbbrev: home.team.abbreviation ?? home.team.displayName,
    awayRecord: extractTeamRecord(away),
    homeRecord: extractTeamRecord(home),
    kickoffAt,
    spread: odds.spread,
    favoriteSide: odds.favoriteSide,
    oddsAway: odds.oddsAway,
    oddsHome: odds.oddsHome,
    atsResult: null,
    status,
    awayScore: parseScore(away.score),
    homeScore: parseScore(home.score),
    period,
    displayClock,
    statusDetail,
    weekNumber,
    seasonType,
    phase: phaseFor(seasonType, weekNumber),
  };

  return applyAtsToGame(game);
}

export function applyAtsToGame(game: GameData): GameData {
  if (
    game.status !== "final" ||
    game.spread == null ||
    !game.favoriteSide ||
    game.awayScore == null ||
    game.homeScore == null
  ) {
    return game;
  }
  return {
    ...game,
    atsResult: computeAtsResult(game.homeScore, game.awayScore, game.spread, game.favoriteSide),
  };
}

function needsOddsFallback(oddsBlock: EspnOddsBlock | undefined): boolean {
  if (!oddsBlock) return true;
  const embedded = extractOdds(oddsBlock);
  return (
    embedded.oddsAway == null ||
    embedded.oddsHome == null ||
    embedded.spread == null ||
    !embedded.favoriteSide
  );
}

export async function buildBoard(
  data: EspnScoreboard,
  requestedSeasonType: number,
  requestedWeek: number,
  opts: ScoreboardOptions,
  startedAt = Date.now(),
): Promise<ScoreboardResult> {
  const oddsDeadlineAt = opts.oddsDeadlineMs != null ? startedAt + opts.oddsDeadlineMs : null;
  const events = (data.events ?? []).filter((e) => e?.id && e.competitions?.[0]);
  const resolvedType = data.season?.type ?? requestedSeasonType;
  const resolvedWeek = data.week?.number ?? requestedWeek;

  let skip = new Set<string>();
  if (opts.skipOddsFallback && events.length > 0) {
    skip = await opts.skipOddsFallback(
      events.map((e) => ({ eventId: e.id, kickoffAt: e.competitions![0]!.date || e.date })),
    );
  }

  const withFallback = opts.withOddsFallback !== false;
  const oddsBlocks = await mapWithConcurrency(events, ODDS_FALLBACK_CONCURRENCY, async (event) => {
    const comp = event.competitions![0]!;
    const embedded = comp.odds?.[0];
    if (!withFallback || skip.has(event.id) || !needsOddsFallback(embedded)) return embedded ?? null;
    if (oddsDeadlineAt != null && Date.now() >= oddsDeadlineAt) return embedded ?? null;
    return (await fetchOddsFallback(event.id, comp.id ?? event.id, oddsDeadlineAt)) ?? embedded ?? null;
  });

  const games: GameData[] = [];
  events.forEach((event, i) => {
    try {
      // Reject events for another slate. An event may omit metadata supplied by its board.
      if ((event.season?.type ?? resolvedType) !== resolvedType ||
          (event.week?.number ?? resolvedWeek) !== resolvedWeek) return;
      const game = parseEvent({
        ...event, season: { type: resolvedType }, week: { number: resolvedWeek },
      }, oddsBlocks[i]);
      if (game) games.push(game);
    } catch (err) {
      console.error(`ESPN event ${event.id} skipped:`, err);
    }
  });

  return {
    games: sortGamesLiveFirstThenChronological(games),
    seasonType: resolvedType,
    week: resolvedWeek,
    seasonYear: seasonYearFromScoreboard(data, resolvedType),
  };
}

export async function fetchScoreboard(
  seasonType = 1,
  week = 2,
  opts: ScoreboardOptions = {},
): Promise<ScoreboardResult> {
  const startedAt = Date.now();
  const data = await fetchJson<EspnScoreboard>(
    `${SCOREBOARD_URL}?seasontype=${seasonType}&week=${week}`,
    "ESPN scoreboard",
    opts.timeoutMs,
  );
  if (!Array.isArray(data.events) || (data.season?.type ?? seasonType) !== seasonType ||
      (data.week?.number ?? week) !== week) {
    throw new Error("Invalid or mismatched ESPN scoreboard");
  }
  return buildBoard(data, seasonType, week, opts, startedAt);
}

/** ESPN's current slate — one scoreboard download (the default endpoint is the current week). */
export async function fetchCurrentScoreboard(opts: ScoreboardOptions = {}): Promise<ScoreboardResult> {
  const startedAt = Date.now();
  const data = await fetchJson<EspnScoreboard>(SCOREBOARD_URL, "ESPN scoreboard", opts.timeoutMs);
  const seasonType = data.season?.type;
  if (!Array.isArray(data.events) || seasonType == null || !Number.isInteger(seasonType) ||
      (seasonType !== 4 && !Number.isInteger(data.week?.number))) {
    throw new Error("Missing ESPN calendar");
  }
  return buildBoard(data, seasonType, data.week?.number ?? 1, opts, startedAt);
}

/**
 * Default home-page week: ESPN current, but after Tuesday noon ET advance to the
 * next slate once the ESPN week is fully final (ESPN often lags after MNF).
 * Status-only lookups — never fetches odds.
 */
export async function resolveCurrentPickemsWeek(now = new Date(), budgetMs?: number): Promise<{
  seasonType: number;
  week: number;
  seasonYear: number;
  /** ESPN's unclamped `season.type` (1 preseason, 2 regular, 3 post, 4 off) — before clamping. */
  rawSeasonType: number;
}> {
  const deadline = budgetMs == null ? Infinity : Date.now() + budgetMs;
  const options = () => ({
    withOddsFallback: false,
    timeoutMs: Math.max(1, Math.min(ESPN_FETCH_TIMEOUT_MS, deadline - Date.now())),
  });
  const current = await fetchCurrentScoreboard(options());
  const rawSeasonType = current.seasonType;
  let seasonType = current.seasonType;
  let week = current.week;
  const clamped = clampToAvailableWeek(seasonType, week);
  seasonType = clamped.seasonType;
  week = clamped.week;

  if (!isAfterTuesdayNoonEt(now)) {
    return { seasonType, week, seasonYear: current.seasonYear, rawSeasonType };
  }

  try {
    const board = seasonType === current.seasonType && week === current.week
      ? current
      : await fetchScoreboard(seasonType, week, options());
    const games = board.games;
    const finished =
      games.length === 0 ||
      games.every((g) => g.status === "final" || /cancel|postpone/i.test(g.statusDetail ?? ""));
    if (!finished) {
      return { seasonType, week, seasonYear: current.seasonYear, rawSeasonType };
    }

    const next = nextAvailableWeek(seasonType, week);
    if (next.seasonType === seasonType && next.week === week) {
      return { seasonType, week, seasonYear: current.seasonYear, rawSeasonType };
    }

    const nextBoard = await fetchScoreboard(next.seasonType, next.week, options());
    if (nextBoard.games.length > 0) {
      return {
        seasonType: next.seasonType,
        week: next.week,
        seasonYear: current.seasonYear,
        rawSeasonType,
      };
    }
  } catch {
    /* fall through to ESPN week */
  }

  return { seasonType, week, seasonYear: current.seasonYear, rawSeasonType };
}
