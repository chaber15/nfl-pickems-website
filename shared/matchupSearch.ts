import type { GameData } from "./types";

const easternGameDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "long",
  day: "numeric",
});

export function matchupSearch(game: Pick<GameData, "awayTeam" | "homeTeam" | "kickoffAt">) {
  const matchup = `${game.awayTeam} at ${game.homeTeam}`;
  const date = easternGameDate.format(new Date(game.kickoffAt));
  const query = new URLSearchParams({ q: `${matchup} ${date}` });
  return {
    href: `https://www.google.com/search?${query}`,
    label: `Search Google for ${matchup} on ${date} (opens in a new tab)`,
  };
}
