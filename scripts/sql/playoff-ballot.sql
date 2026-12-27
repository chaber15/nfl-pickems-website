CREATE TABLE IF NOT EXISTS playoff_ballots (
  season_id uuid NOT NULL
    CONSTRAINT playoff_ballots_season_id_seasons_id_fk REFERENCES seasons(id) ON DELETE CASCADE,
  user_id uuid NOT NULL
    CONSTRAINT playoff_ballots_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE,
  standings text NOT NULL,
  scoring text NOT NULL,
  CONSTRAINT playoff_ballots_season_id_user_id_pk PRIMARY KEY (season_id, user_id),
  CONSTRAINT playoff_ballots_standings_check CHECK (standings IN ('combined', 'separate')),
  CONSTRAINT playoff_ballots_scoring_check CHECK (scoring IN ('points', 'confidence', 'weighted'))
);
