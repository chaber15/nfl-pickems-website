export const BALLOT_STANDINGS_OPTIONS = [
  {
    value: "combined",
    label: "Combined",
    description: "Playoff games keep counting toward the season standings, like now.",
  },
  {
    value: "separate",
    label: "Separate",
    description: "The regular season standings stop after Week 18, and the playoffs get their own leaderboard and their own winner.",
  },
] as const;

export const BALLOT_SCORING_OPTIONS = [
  {
    value: "points",
    label: "1 point per game",
    description: "Every correct pick against the spread is 1 point and a push is half a point. This is how win % works now.",
  },
  {
    value: "confidence",
    label: "Every game is a confidence bet",
    description: "Every pick wins or loses units at the posted odds, like a star bet. This is how playoff P/L works now.",
  },
  {
    value: "weighted",
    label: "Weighted by round",
    description: "Wild Card games are worth 1 point, Divisional 2, Conference 4, and the Super Bowl 8. That makes the Divisional, Conference, and Super Bowl rounds each worth about the same in total.",
  },
] as const;

export type BallotAnswers = {
  standings: (typeof BALLOT_STANDINGS_OPTIONS)[number]["value"];
  scoring: (typeof BALLOT_SCORING_OPTIONS)[number]["value"];
};

export type BallotResponse = {
  answers: BallotAnswers | null;
  totalVotes: number;
  counts: { [Question in keyof BallotAnswers]: Record<BallotAnswers[Question], number> };
};
