import type { GameData } from "../shared/types";

// Only the documented NFL Games fields we need. This feed never supplies betting lines or grades.
interface BackupGame {
  date: string;
  updated_at: string;
  visitor_team?: { abbreviation: string };
  home_team?: { abbreviation: string };
  status_state: string;
  visitor_team_score: number;
  home_team_score: number;
}

let recent: { until: number; request: Promise<BackupGame[]> } | undefined;

async function fetchBackup(key: string, now: number): Promise<BackupGame[]> {
  const url = new URL("https://api.balldontlie.io/nfl/v1/games");
  // Include both sides of midnight for night games, independent of the provider's time zone.
  for (const offset of [-1, 0, 1]) {
    url.searchParams.append("dates[]", new Date(now + offset * 86400_000).toISOString().slice(0, 10));
  }
  const res = await fetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(1200) });
  if (!res.ok) throw new Error(`Backup scores returned ${res.status}`);
  const body = await res.json() as { data?: BackupGame[] };
  return Array.isArray(body?.data) ? body.data : [];
}

/** Display-only overlay for stale events. Never change a game's identity or mark a pick final. */
export async function withBackupScores(games: GameData[], staleSince: Map<string, number>): Promise<GameData[]> {
  const key = process.env.BALLDONTLIE_API_KEY;
  const now = Date.now();
  if (!key || !staleSince.size) return games;
  if (!recent || recent.until <= now) {
    recent = {
      until: now + 20_000,
      request: fetchBackup(key, now).catch((err) => {
        console.warn("[games] backup unavailable:", err);
        return [];
      }),
    };
  }
  const scores = await recent.request;
  return games.map((game) => {
    const asOf = staleSince.get(game.espnEventId);
    const kickoff = Date.parse(game.kickoffAt);
    if (asOf == null || game.status === "final" || kickoff > now) return game;
    const match = scores.find((g) =>
      g?.home_team?.abbreviation === game.homeAbbrev &&
      g.visitor_team?.abbreviation === game.awayAbbrev &&
      Math.abs(Date.parse(g.date) - kickoff) < 60 * 60_000);
    if (!match || !["in_progress", "final"].includes(match.status_state)) return game;
    const updated = Date.parse(match.updated_at);
    if (!(updated > asOf && updated <= now + 60_000)) return game;
    const { visitor_team_score: away, home_team_score: home } = match;
    if (!Number.isInteger(away) || !Number.isInteger(home) ||
        away < (game.awayScore ?? 0) || home < (game.homeScore ?? 0)) return game;
    return {
      ...game, awayScore: away, homeScore: home, status: "in_progress", period: null, displayClock: null,
      statusDetail: match.status_state === "final" ? "Backup · Final pending" : "Backup score",
    };
  });
}
