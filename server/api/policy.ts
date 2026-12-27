import { HttpError } from "./errors";
import { isValidPickemsWeek } from "../../shared/weekUtils";

/** Public, CDN-cacheable read endpoints (no per-user data). */
const PUBLIC_CACHEABLE_PATHS = new Set(["games", "games/scores", "calendar", "calendar/current"]);

export const PUBLIC_CDN_CACHE = "public, s-maxage=60, stale-while-revalidate=120";
export const LIVE_CDN_CACHE = "public, s-maxage=3";
export const PUBLIC_BROWSER_CACHE = "public, max-age=0, must-revalidate";
export const PRIVATE_NO_STORE = "private, no-store";

/**
 * Cache headers for a response. Only successful GETs of the public slate
 * endpoints are cacheable (3s during play, 60s otherwise); everything else is private.
 */
export function cacheHeadersFor(
  path: string,
  method: string,
  statusCode: number,
  source?: string,
  fresh = false,
): Record<string, string> {
  // ESPN-/DB-fallback answers are never CDN-cached: a CDN copy could outlive the fallback.
  if (fresh || source === "espn" || source === "db-fallback") return { "Cache-Control": PRIVATE_NO_STORE };
  if (method === "GET" && statusCode === 200 && PUBLIC_CACHEABLE_PATHS.has(path)) {
    return {
      "Cache-Control": PUBLIC_BROWSER_CACHE,
      "Netlify-CDN-Cache-Control": source === "live" ? LIVE_CDN_CACHE : PUBLIC_CDN_CACHE,
    };
  }
  return { "Cache-Control": PRIVATE_NO_STORE };
}

/**
 * CSRF defense in depth: a POST carrying an Origin header must come from the
 * same host. Requests without Origin (curl, same-origin older browsers) pass;
 * SameSite=Lax cookies already cover those.
 */
export function isOriginAllowed(
  method: string,
  origin: string | undefined,
  host: string | undefined,
): boolean {
  if (method !== "POST") return true;
  if (origin === undefined || origin === "") return true;
  if (!host) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  return originHost.toLowerCase() === host.trim().toLowerCase();
}

/** Is (seasonType, week) a week this site runs pick'ems for? (Regular 1–18, playoffs excl. Pro Bowl.) */
export function isValidWeekParams(seasonType: number, week: number): boolean {
  return isValidPickemsWeek(seasonType, week);
}

/** Parse + validate ?seasonType=&week= (defaults 2 / 1). Invalid → 400. */
export function parseWeekQuery(params: Record<string, string | undefined>): {
  seasonType: number;
  week: number;
} {
  const rawType = params.seasonType;
  const rawWeek = params.week;
  const seasonType = rawType === undefined || rawType === "" ? 2 : Number(rawType);
  const week = rawWeek === undefined || rawWeek === "" ? 1 : Number(rawWeek);
  const intLike = (s: string | undefined) => s === undefined || s === "" || /^\d+$/.test(s.trim());
  if (!intLike(rawType) || !intLike(rawWeek) || !isValidWeekParams(seasonType, week)) {
    throw new HttpError(400, "Invalid week", "INVALID_WEEK");
  }
  return { seasonType, week };
}

/**
 * Optional week filter: both params absent/empty → null (season scope). Otherwise delegates to
 * parseWeekQuery, so a lone `week` gets seasonType 2 and a lone `seasonType` gets week 1; invalid → 400.
 */
export function parseOptionalWeekQuery(params: Record<string, string | undefined>): {
  seasonType: number;
  week: number;
} | null {
  const absent = (s: string | undefined) => s === undefined || s === "";
  if (absent(params.seasonType) && absent(params.week)) return null;
  return parseWeekQuery(params);
}
