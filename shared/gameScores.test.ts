import assert from "node:assert/strict";
import { test } from "node:test";
import { applyGameScores, preserveFallbackScores, toScoreRow, type GameScoresResponse } from "./gameScores";
import { makeGame } from "./testFixtures";

const snapshot = (...scores: GameScoresResponse["scores"]): GameScoresResponse => ({
  seasonType: 2, week: 1, source: "db", updatedAt: 1, snapshotAt: 2, slateVersion: "test", scores,
});

test("score updates are matched by ID and preserve slate fields", () => {
  const first = makeGame("401", { spread: 3.5, favoriteSide: "away", oddsAway: 105 });
  const second = makeGame("402", { status: "in_progress", awayScore: 3, homeScore: 3, period: 2, displayClock: "2:00" });
  const rows = snapshot(
    toScoreRow({ ...second, statusDetail: "Timeout", displayClock: null }),
    toScoreRow({ ...first, awayScore: 31, period: 5, atsResult: "favorite", preOtAwayScore: 24, preOtHomeScore: 24 }),
  );
  const merged = applyGameScores([first, second], "test", rows);
  assert.ok(merged);
  assert.equal(merged[0].awayScore, 31);
  assert.equal(merged[0].period, 5);
  assert.equal(merged[0].atsResult, "favorite");
  assert.equal(merged[0].preOtHomeScore, 24);
  assert.equal(merged[0].spread, 3.5);
  assert.equal(merged[0].favoriteSide, "away");
  assert.equal(merged[0].oddsAway, 105);
  assert.equal(merged[1].awayScore, 3);
  assert.equal(merged[1].displayClock, null);
  assert.equal(merged[1].statusDetail, "Timeout");
});

test("incompatible score snapshots leave the existing slate untouched", () => {
  const games = [makeGame("A"), makeGame("B")];
  const [a, b] = games.map(toScoreRow);
  const malformed = b.slice(0, -1) as typeof b;
  for (const response of [
    snapshot(a), snapshot(a, a), snapshot(a, malformed), snapshot(a, toScoreRow(makeGame("C"))),
    { ...snapshot(a, b), week: 2 }, { ...snapshot(a, b), slateVersion: "new" },
  ]) assert.equal(applyGameScores(games, "test", response), null);
  assert.equal(games[0].awayScore, 17);
  assert.equal(games[1].homeScore, 24);
});

test("fallback data preserves known scores and accepts an explicit postponement", () => {
  const live = makeGame("live", { status: "in_progress", atsResult: null, displayClock: "2:56" });
  const final = makeGame("final");
  const newGame = makeGame("new", { status: "in_progress", awayScore: 0, homeScore: 7 });
  const [savedLive, savedFinal, added] = preserveFallbackScores([live, final], [
    { ...live, awayScore: undefined, homeScore: 0, displayClock: null },
    { ...final, status: "in_progress", atsResult: null }, newGame,
  ]);
  assert.equal(savedLive.awayScore, live.awayScore);
  assert.equal(savedLive.displayClock, live.displayClock);
  assert.equal(savedFinal.status, "final");
  assert.equal(added, newGame);
  const postponed = { ...live, status: "scheduled" as const, statusDetail: "Postponed" };
  assert.equal(preserveFallbackScores([live], [postponed])[0], postponed);
});
