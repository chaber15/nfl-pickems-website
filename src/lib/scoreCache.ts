import type { GameData } from "@shared/types";
import { isValidPickemsWeek } from "@shared/weekUtils";
import { storageGet, storageSet } from "./storage";

const PREFIX = "pickems:scores:v1:";
const MAX_AGE = 7 * 86_400_000;
type Selection = { seasonType: number; week: number };
type Snapshot = Selection & { games: GameData[]; updatedAt: number; snapshotAt?: number };

function read(key: string) {
  try {
    const value = JSON.parse(storageGet(PREFIX + key) ?? "null");
    if (value && isValidPickemsWeek(value.seasonType, value.week) &&
        Number.isFinite(value.savedAt) && Math.abs(Date.now() - value.savedAt) < MAX_AGE) return value;
  } catch {
    // A corrupt snapshot is a cache miss, never a startup error.
  }
  return null;
}

export function lastWeek(): Selection | null {
  const current = read("week");
  // A calendar response can succeed just before the connection drops on the games request.
  const saved = current && readScores(current.seasonType, current.week) ? current : read("viewed") ?? current;
  return saved && { seasonType: saved.seasonType, week: saved.week };
}

export function rememberWeek({ seasonType, week }: Selection) {
  storageSet(PREFIX + "week", JSON.stringify({ seasonType, week, savedAt: Date.now() }));
}

export function readScores(seasonType: number, week: number): Snapshot | null {
  const saved = read(`${seasonType}-${week}`);
  if (saved?.seasonType !== seasonType || saved.week !== week || !Number.isFinite(saved.updatedAt) ||
      !Array.isArray(saved.games) || !saved.games.length) return null;
  const valid = saved.games.every((g: GameData) =>
    g?.seasonType === seasonType && g.weekNumber === week && typeof g.id === "string" &&
    typeof g.awayAbbrev === "string" && typeof g.homeAbbrev === "string" &&
    Number.isFinite(Date.parse(g.kickoffAt)) && ["scheduled", "in_progress", "final"].includes(g.status) &&
    (g.displayClock == null || typeof g.displayClock === "string") &&
    (g.statusDetail == null || typeof g.statusDetail === "string") &&
    (g.awayScore == null || Number.isFinite(g.awayScore)) && (g.homeScore == null || Number.isFinite(g.homeScore)));
  return valid ? { ...saved, snapshotAt: Number.isFinite(saved.snapshotAt) ? saved.snapshotAt : undefined } : null;
}

// Public /games data only. Never persist a player's picks, profile or session response here.
export function saveScores({ seasonType, week, games, updatedAt, snapshotAt }: Snapshot) {
  if (!games.length) return;
  const selection = { seasonType, week, savedAt: Date.now() };
  storageSet(PREFIX + `${seasonType}-${week}`, JSON.stringify({ ...selection, games, updatedAt, snapshotAt }));
  storageSet(PREFIX + "viewed", JSON.stringify(selection));
}
