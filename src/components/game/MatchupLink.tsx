import { matchupSearch } from "@shared/matchupSearch";
import type { GameData } from "@shared/types";

export function MatchupLink({
  game,
  className = "",
}: {
  game: Pick<GameData, "awayTeam" | "homeTeam" | "kickoffAt">;
  className?: string;
}) {
  const { href, label } = matchupSearch(game);

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      className={`inline-flex size-11 shrink-0 items-center justify-center self-center rounded-lg text-muted transition-colors hover:bg-card-elevated hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky ${className}`}
    >
      @
    </a>
  );
}
