import type { GameData } from "@shared/types";
import type { ResultTone, Venue } from "../../lib/gameStatus";
import { tonePanel, toneText } from "../../lib/tone";
import { TeamLogo } from "./TeamLogo";

/**
 * One side of the matchup. Once scores show, the panel color follows the spread
 * (covered = green, didn't cover = red, push = gold) — not who won outright.
 */
export function TeamPanel({
  game,
  venue,
  showScores,
  fillMatchup,
  atsTone,
  picked,
}: {
  game: GameData;
  venue: Venue;
  showScores: boolean;
  fillMatchup: boolean;
  /** ATS tone for this team (live or final); null when there is no line to grade against. */
  atsTone: ResultTone;
  picked: boolean;
}) {
  const abbrev = venue === "away" ? game.awayAbbrev : game.homeAbbrev;
  const name = venue === "away" ? game.awayTeam : game.homeTeam;
  const record = venue === "away" ? game.awayRecord : game.homeRecord;
  const score = venue === "away" ? game.awayScore : game.homeScore;

  const panelClass = showScores
    ? atsTone
      ? tonePanel(atsTone)
      : "bg-[var(--bg-card-elevated)]"
    : picked
      ? "bg-[var(--bg-card-elevated)] ring-2 ring-[var(--border-card)]"
      : fillMatchup
        ? "bg-[var(--bg-card-elevated)]/60"
        : "";

  return (
    <div
      className={`flex min-w-0 flex-col items-center gap-1 rounded-xl text-center ${panelClass} ${
        fillMatchup
          ? "px-1.5 py-2 sm:flex-row sm:justify-between sm:gap-3 sm:px-4 sm:py-3"
          : "p-1"
      }`}
    >
      <TeamLogo abbrev={abbrev} name={name} size={showScores ? 44 : 56} />
      <div className={`w-full min-w-0 wrap-anywhere ${fillMatchup ? "sm:w-auto sm:flex-1" : ""}`}>
        <p className={`text-sm leading-tight font-bold ${fillMatchup ? "sm:text-base" : ""}`}>
          {name}
        </p>
        <p className="font-mono text-xs text-[var(--text-muted)]">
          {record ?? `${abbrev} · ${venue}`}
        </p>
      </div>
      {showScores && (
        <span
          className={`mt-auto shrink-0 font-mono text-2xl font-bold tabular-nums sm:mt-0 sm:text-3xl ${toneText(atsTone, "")}`}
        >
          {score}
        </span>
      )}
    </div>
  );
}
