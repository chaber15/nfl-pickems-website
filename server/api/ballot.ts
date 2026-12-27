import type { HandlerEvent } from "@netlify/functions";
import { count, eq, sql } from "drizzle-orm";
import {
  BALLOT_SCORING_OPTIONS,
  BALLOT_STANDINGS_OPTIONS,
  type BallotAnswers,
  type BallotResponse,
} from "../../shared/playoffBallot";
import { getDb, schema } from "../db";
import { resolveActiveSeasonId } from "../espn/sync";
import { HttpError } from "./errors";
import { json, parseJsonBody, requireUser } from "./http";

export async function handleBallot(event: HandlerEvent) {
  const { user } = await requireUser(event);
  let submission: BallotAnswers | null = null;
  if (event.httpMethod === "POST") {
    const { standings, scoring } = parseJsonBody(event);
    const standingsOption = BALLOT_STANDINGS_OPTIONS.find((option) => option.value === standings);
    const scoringOption = BALLOT_SCORING_OPTIONS.find((option) => option.value === scoring);
    if (!standingsOption || !scoringOption) {
      throw new HttpError(400, "Choose an answer for both ballot questions.", "INVALID_REQUEST");
    }
    submission = { standings: standingsOption.value, scoring: scoringOption.value };
  }

  const seasonId = await resolveActiveSeasonId();
  if (!seasonId) throw new HttpError(404, "No active season is available.", "NO_ACTIVE_SEASON");

  const db = getDb();
  const ballot = schema.playoffBallots;
  const tally = db
    .select({
      standings: ballot.standings,
      scoring: ballot.scoring,
      votes: count(),
      ownVotes: sql<number>`count(*) filter (where ${ballot.userId} = ${user.id})`.mapWith(Number),
    })
    .from(ballot)
    .where(eq(ballot.seasonId, seasonId))
    .groupBy(ballot.standings, ballot.scoring);

  // Read back within the upsert transaction so a concurrent edit cannot replace
  // this user's answers before the tally includes them.
  const rows = submission
    ? (await db.batch([
        db.insert(ballot)
          .values({ seasonId, userId: user.id, ...submission })
          .onConflictDoUpdate({ target: [ballot.seasonId, ballot.userId], set: submission }),
        tally,
      ]))[1]
    : await tally;

  const result: BallotResponse = {
    answers: null,
    totalVotes: 0,
    counts: {
      standings: { combined: 0, separate: 0 },
      scoring: { points: 0, confidence: 0, weighted: 0 },
    },
  };
  for (const { standings, scoring, votes, ownVotes } of rows) {
    result.counts.standings[standings] += votes;
    result.counts.scoring[scoring] += votes;
    result.totalVotes += votes;
    if (ownVotes > 0) result.answers = { standings, scoring };
  }

  return json(200, result);
}
