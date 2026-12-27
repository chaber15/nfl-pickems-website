import { formatLiveClockLabel } from "@shared/liveClock";
import { formatKickoff } from "@shared/pickDisplay";
import { isPostponed } from "@shared/gameStatus";
import { weekLabel } from "@shared/weekUtils";
import { useGames } from "../lib/gamesContext";
import { useWeek } from "../lib/weekContext";
import { MatchupLink } from "./game/MatchupLink";

export function ScoreStatus() {
  const { updatedAt, stale, refresh, refreshing } = useGames();
  if (!updatedAt) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-sm font-semibold text-muted">
      <span>
        {stale ? "Saved · ESPN as of" : "Checked"} {new Date(updatedAt).toLocaleString(undefined, {
          month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
        })}
      </span>
      <button type="button" className="min-h-11 px-2 text-accent" disabled={refreshing} onClick={() => void refresh()}>
        Refresh
      </button>
    </div>
  );
}

/** Public scores stay readable while the session, lines or personal picks are unavailable. */
export function ScoreList() {
  const { games } = useGames();
  const { seasonType, week } = useWeek();
  return (
    <section className="mx-auto w-full max-w-xl space-y-2">
      <h2 className="font-display text-3xl">{weekLabel(seasonType, week)} scores</h2>
      <ScoreStatus />
      <ul className="divide-y divide-border rounded-2xl border-2 border-border bg-card px-4">
        {games.map((g) => {
          const started = g.status !== "scheduled";
          const label = g.status === "in_progress" ? formatLiveClockLabel(g)
            : g.status === "final" ? "Final" : isPostponed(g) ? g.statusDetail : formatKickoff(g.kickoffAt);
          return (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-x-2 py-0.5">
              <span className="inline-flex min-w-0 items-center font-mono font-bold">
                <span className="min-w-0 wrap-anywhere">{g.awayAbbrev}{started && ` ${g.awayScore ?? "–"}`}</span>
                <MatchupLink game={g} />
                <span className="min-w-0 wrap-anywhere">{g.homeAbbrev}{started && ` ${g.homeScore ?? "–"}`}</span>
              </span>
              <span className="min-w-0 text-sm font-semibold wrap-anywhere text-muted">{label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
