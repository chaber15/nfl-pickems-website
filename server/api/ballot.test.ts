import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { HandlerEvent } from "@netlify/functions";
import { invalidateActiveSeasonCache } from "../espn/sync";
import { installFakeDb } from "../testDb";
import { handleBallot } from "./ballot";
import { HttpError } from "./errors";

const USER = {
  "users.id": "user-1",
  "users.username": "current-player",
  "users.is_banned": false,
  "users.created_at": "2026-09-01T00:00:00Z",
};

const EMPTY_RESULT = {
  answers: null,
  totalVotes: 0,
  counts: {
    standings: { combined: 0, separate: 0 },
    scoring: { points: 0, confidence: 0, weighted: 0 },
  },
};

function event(method = "GET", body?: object): HandlerEvent {
  return {
    httpMethod: method,
    rawUrl: "http://localhost/api/ballot",
    rawQuery: "",
    path: "/api/ballot",
    headers: { cookie: "pickems_session=token" },
    multiValueHeaders: {},
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    body: body === undefined ? null : JSON.stringify(body),
    isBase64Encoded: false,
  };
}

function rejectsWith(call: Promise<unknown>, status: number, code: string) {
  return assert.rejects(call, (error: unknown) =>
    error instanceof HttpError && error.status === status && error.code === code,
  );
}

let fake: ReturnType<typeof installFakeDb> | undefined;

afterEach(() => {
  fake?.reset();
  invalidateActiveSeasonCache();
});

it("requires a valid session for ballot reads and writes", async () => {
  fake = installFakeDb(() => [{ ...USER, "users.is_banned": true }]);
  await rejectsWith(handleBallot({ ...event(), headers: {} }), 401, "UNAUTHORIZED");
  await rejectsWith(handleBallot(event()), 401, "UNAUTHORIZED");
  await rejectsWith(handleBallot(event("POST", { standings: "combined", scoring: "points" })), 401, "UNAUTHORIZED");
  assert.ok(fake.queries.every(({ sql }) => /from "sessions"/.test(sql)));
});

it("starts with empty results and uses the newest season when none is pinned", async () => {
  fake = installFakeDb(({ sql }) => {
    if (/from "sessions"/.test(sql)) return [USER];
    if (/from "seasons" order by "seasons"."year" desc/.test(sql)) return [{ id: "latest-season" }];
    return [];
  });

  const response = await handleBallot(event());
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), EMPTY_RESULT);
  const tally = fake.queries.find(({ sql }) => /from "playoff_ballots"/.test(sql));
  assert.deepEqual(tally?.params, ["user-1", "latest-season"]);
});

it("reports an unavailable ballot when there is no active season", async () => {
  fake = installFakeDb(({ sql }) => /from "sessions"/.test(sql) ? [USER] : []);
  await rejectsWith(handleBallot(event()), 404, "NO_ACTIVE_SEASON");
  assert.ok(!fake.queries.some(({ sql }) => sql.includes("playoff_ballots")));
});

it("returns only the signed-in player's answers and per-question counts for the active season", async () => {
  let hasVoted = true;
  fake = installFakeDb(({ sql }) => {
    if (/from "sessions"/.test(sql)) return [USER];
    if (/from "site_settings"/.test(sql)) return [{ current_season_id: "active-season" }];
    if (/from "playoff_ballots"/.test(sql)) {
      return [
        ["combined", "points", "2", "0"],
        ["combined", "confidence", "1", "0"],
        ["separate", "confidence", "2", hasVoted ? "1" : "0"],
      ];
    }
    return [];
  });

  const response = await handleBallot(event());
  const result = {
    answers: { standings: "separate", scoring: "confidence" },
    totalVotes: 5,
    counts: {
      standings: { combined: 3, separate: 2 },
      scoring: { points: 2, confidence: 3, weighted: 0 },
    },
  };
  assert.deepEqual(JSON.parse(response.body), result);
  const tally = fake.queries.find(({ sql }) => /from "playoff_ballots"/.test(sql));
  assert.ok(tally);
  assert.match(tally.sql, /count\(\*\) filter \(where "user_id" = \$1\)/);
  assert.match(tally.sql, /where "playoff_ballots"\."season_id" = \$2 group by "playoff_ballots"\."standings", "playoff_ballots"\."scoring"/);
  assert.deepEqual(tally.params, ["user-1", "active-season"]);

  hasVoted = false;
  assert.deepEqual(JSON.parse((await handleBallot(event())).body), { ...result, answers: null });
});

it("requires two recognized answers before any ballot query", async () => {
  fake = installFakeDb(({ sql }) => /from "sessions"/.test(sql) ? [USER] : []);
  for (const body of [
    {},
    { standings: "combined" },
    { scoring: "points" },
    { standings: "unknown", scoring: "confidence" },
    { standings: "separate", scoring: "unknown" },
    { standings: ["combined"], scoring: { value: "points" } },
  ]) {
    await rejectsWith(handleBallot(event("POST", body)), 400, "INVALID_REQUEST");
  }
  await rejectsWith(handleBallot({ ...event("POST"), body: "{" }), 400, "INVALID_REQUEST");
  assert.ok(fake.queries.every(({ sql }) => /from "sessions"/.test(sql)));
});

it("upserts both answers against the session and active season, then returns the updated tally", async () => {
  let saved: string[] | undefined;
  fake = installFakeDb(({ sql, params }) => {
    if (/from "sessions"/.test(sql)) return [USER];
    if (/from "site_settings"/.test(sql)) return [{ current_season_id: "active-season" }];
    if (/^insert into "playoff_ballots"/.test(sql)) {
      assert.match(sql, /on conflict \("season_id","user_id"\) do update set "standings" = \$5, "scoring" = \$6/);
      assert.deepEqual(params.slice(0, 2), ["active-season", "user-1"]);
      assert.deepEqual(params.slice(2, 4), params.slice(4));
      saved = params.slice(2, 4).map(String);
    }
    if (/from "playoff_ballots"/.test(sql) && saved) return [[...saved, "1", "1"]];
    return [];
  });

  const first = await handleBallot(event("POST", {
    standings: "combined",
    scoring: "points",
    seasonId: "different-season",
    userId: "other-player",
    username: "other-player",
  }));
  assert.deepEqual(JSON.parse(first.body), {
    answers: { standings: "combined", scoring: "points" },
    totalVotes: 1,
    counts: {
      standings: { combined: 1, separate: 0 },
      scoring: { points: 1, confidence: 0, weighted: 0 },
    },
  });

  const edited = await handleBallot(event("POST", { standings: "separate", scoring: "weighted" }));
  const updated = {
    answers: { standings: "separate", scoring: "weighted" },
    totalVotes: 1,
    counts: {
      standings: { combined: 0, separate: 1 },
      scoring: { points: 0, confidence: 0, weighted: 1 },
    },
  };
  assert.deepEqual(JSON.parse(edited.body), updated);
  assert.deepEqual(JSON.parse((await handleBallot(event())).body), updated);
  assert.deepEqual(fake.queries.filter(({ batch }) => batch != null).map(({ batch }) => batch), [1, 1, 2, 2]);
});
