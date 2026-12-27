import { afterEach, test, mock } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import type { HandlerEvent } from "@netlify/functions";
import { applyGameScores } from "../../shared/gameScores";
import { installFakeDb } from "../testDb";
import { invalidateActiveSeasonCache } from "../espn/sync";
import { routeApiRequest } from "./router";

const event = {
  httpMethod: "GET", path: "/api/games", headers: {}, queryStringParameters: { seasonType: "2", week: "8" },
} as unknown as HandlerEvent;
const scoreEvent = { ...event, path: "/api/games/scores" };
const originalEnv = process.env;
let fake: ReturnType<typeof installFakeDb>;
afterEach(() => {
  process.env = originalEnv;
  fake?.reset();
  invalidateActiveSeasonCache();
  mock.restoreAll();
});

function setup(age: number, displayClock = "6:42") {
  process.env = { ...originalEnv, DATABASE_URL: "test", BALLDONTLIE_API_KEY: "" };
  mock.method(console, "error", () => {});
  const now = Date.now();
  const game = {
    "games.id": "db-game", week_id: "week-1", espn_event_id: "401", away_abbrev: "BUF", home_abbrev: "NYJ",
    away_team: "Buffalo", home_team: "New York", kickoff_at: new Date(now - 3600_000).toISOString(),
    spread_cents: 30, favorite_side: "away", status: "in_progress", away_score: 10, home_score: 7,
    period: 4, display_clock: displayClock, updated_at: new Date(now - age).toISOString(),
    week_number: 8, season_type: 2, phase: "regular",
  };
  fake = installFakeDb(({ sql }) => {
    if (sql.includes('from "site_settings"')) return [{ current_season_id: "s" }];
    if (sql.includes('from "games"')) return [game];
    if (sql.startsWith('update "games"')) {
      game.away_score = 17;
      game.updated_at = new Date().toISOString();
    }
    return [];
  });
  return game;
}

function board(date: string) {
  return {
    season: { type: 2, year: 2026 }, week: { number: 8 },
    events: [{
      id: "401", date, season: { type: 2 }, week: { number: 8 },
      competitions: [{ id: "401", date, status: { period: 4, displayClock: "6:27", type: { state: "in" } },
        competitors: [
          { homeAway: "away", score: "17", team: { displayName: "Buffalo", abbreviation: "BUF" } },
          { homeAway: "home", score: "7", team: { displayName: "New York", abbreviation: "NYJ" } },
        ],
      }],
    }],
  };
}

test("four simultaneous viewers share a scoreboard and one guarded batch without odds or pick writes", async () => {
  const game = setup(12_000);
  const upstream = mock.method(globalThis, "fetch", async () => Response.json(board(game.kickoff_at)));
  const responses = await Promise.all([event, scoreEvent, scoreEvent, event].map(routeApiRequest));
  assert.equal(upstream.mock.callCount(), 1);
  const writes = fake.queries.filter((q) => !q.sql.startsWith("select"));
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /^update "games".*"updated_at" </);
  assert.doesNotMatch(writes[0].sql, /spread_cents|favorite_side|picks/);
  assert.equal(writes[0].batch, 1);
  const full = JSON.parse(responses[0].body);
  for (const res of responses) {
    const body = JSON.parse(res.body);
    assert.equal(res.headers["Netlify-CDN-Cache-Control"], "public, s-maxage=3");
    assert.equal((body.games ?? applyGameScores(full.games, full.slateVersion, body))[0].awayScore, 17);
    assert.equal(body.stale, false);
    assert.equal(body.slateVersion, full.slateVersion);
  }
  assert.equal(JSON.parse(responses[1].body).games, undefined);
});

test("slate versions ignore score changes and detect line, kickoff and membership changes", async () => {
  const game = setup(0);
  const upstream = mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected upstream request"); });
  const rows = [game, { ...game, "games.id": "db-game-2", espn_event_id: "402" }];
  fake = installFakeDb(({ sql }) => {
    if (sql.includes('from "site_settings"')) return [{ current_season_id: "s" }];
    return sql.includes('from "games"') ? rows : [];
  });
  const before = JSON.parse((await routeApiRequest(event)).body);
  game.away_score = 17;
  game.display_clock = "6:29";
  rows.reverse();
  const live = JSON.parse((await routeApiRequest(scoreEvent)).body);
  assert.equal(live.slateVersion, before.slateVersion);
  assert.equal(applyGameScores(before.games, before.slateVersion, live)?.[0].awayScore, 17);

  game.spread_cents = 45;
  const line = JSON.parse((await routeApiRequest(scoreEvent)).body);
  assert.notEqual(line.slateVersion, live.slateVersion);
  assert.equal(applyGameScores(before.games, before.slateVersion, line), null);
  const full = await routeApiRequest({ ...event, queryStringParameters: { ...event.queryStringParameters, fresh: "1" } });
  assert.equal(JSON.parse(full.body).slateVersion, line.slateVersion);
  assert.equal(JSON.parse(full.body).games.find((g: { id: string }) => g.id === "401").spread, 4.5);
  assert.equal(full.headers["Cache-Control"], "private, no-store");
  assert.equal(full.headers["Netlify-CDN-Cache-Control"], undefined);

  game.kickoff_at = new Date(Date.parse(game.kickoff_at) + 30 * 60_000).toISOString();
  const kickoff = JSON.parse((await routeApiRequest(scoreEvent)).body);
  assert.notEqual(kickoff.slateVersion, line.slateVersion);
  rows.pop();
  const smaller = JSON.parse((await routeApiRequest(scoreEvent)).body);
  assert.notEqual(smaller.slateVersion, kickoff.slateVersion);
  assert.equal(upstream.mock.callCount(), 0);
});

test("a 16-game mixed slate stays under 1 KB gzipped", async (t) => {
  const game = setup(0);
  const upstream = mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected upstream request"); });
  const teams = ["Arizona Cardinals", "Atlanta Falcons", "Baltimore Ravens", "Buffalo Bills", "Carolina Panthers",
    "Chicago Bears", "Cincinnati Bengals", "Cleveland Browns", "Dallas Cowboys", "Denver Broncos", "Detroit Lions",
    "Green Bay Packers", "Houston Texans", "Indianapolis Colts", "Jacksonville Jaguars", "Kansas City Chiefs",
    "Las Vegas Raiders", "Los Angeles Chargers", "Los Angeles Rams", "Miami Dolphins", "Minnesota Vikings",
    "New England Patriots", "New Orleans Saints", "New York Giants", "New York Jets", "Philadelphia Eagles",
    "Pittsburgh Steelers", "San Francisco 49ers", "Seattle Seahawks", "Tampa Bay Buccaneers", "Tennessee Titans",
    "Washington Commanders"];
  const now = Date.now();
  const rows = Array.from({ length: 16 }, (_, i) => ({
    ...game,
    "games.id": `db-game-${i}`,
    espn_event_id: String(401720521 + i),
    away_team: teams[i * 2], away_abbrev: teams[i * 2].slice(-4).toUpperCase(), away_record: `${i % 6}-${7 - i % 6}`,
    home_team: teams[i * 2 + 1], home_abbrev: teams[i * 2 + 1].slice(-4).toUpperCase(), home_record: `${i % 4}-${7 - i % 4}`,
    spread_cents: 15 + (i % 6) * 10, favorite_side: i % 3 ? "away" : "home", odds_away: -110 + i, odds_home: -110 - i,
    kickoff_at: new Date(now + (i < 8 ? -3 : i < 14 ? -1 : 3) * 3600_000).toISOString(),
    status: i < 8 ? "final" : i < 14 ? "in_progress" : "scheduled",
    away_score: i < 14 ? 9 + (i * 7 % 23) : null, home_score: i < 14 ? 7 + (i * 13 % 30) : null,
    period: i < 7 ? 4 : i < 14 ? 5 - i % 4 : null,
    display_clock: i < 8 ? "0:00" : i < 14 ? `${i - 5}:${2 * i + 9}` : null,
    status_detail: i < 7 ? "Final" : i === 7 ? "Final/OT" : i < 13 ? `Q${5 - i % 4}` : i === 13 ? "Timeout" : "Scheduled",
    pre_ot_away_score: i === 7 ? 20 : null, pre_ot_home_score: i === 7 ? 20 : null,
  }));
  fake = installFakeDb(({ sql }) => {
    if (sql.includes('from "site_settings"')) return [{ current_season_id: "s" }];
    return sql.includes('from "games"') ? rows : [];
  });
  const [full, compact] = await Promise.all([event, scoreEvent].map(routeApiRequest));
  assert.equal(full.statusCode, 200);
  assert.equal(compact.statusCode, 200);
  assert.equal(JSON.parse(compact.body).scores.length, 16);
  assert.equal(upstream.mock.callCount(), 0);
  const fullBytes = gzipSync(full.body).length;
  const compactBytes = gzipSync(compact.body).length;
  t.diagnostic(`Full ${Buffer.byteLength(full.body)} B JSON / ${fullBytes} B gzip, compact ${Buffer.byteLength(compact.body)} B JSON / ${compactBytes} B gzip`);
  assert.ok(compactBytes < 1000);
  assert.ok(compactBytes < fullBytes / 2);
});

test("five seconds is fresh mid-quarter but refreshes inside the final two minutes", async () => {
  const game = setup(5000);
  const upstream = mock.method(globalThis, "fetch", async () => Response.json(board(game.kickoff_at)));
  await routeApiRequest(event);
  assert.equal(upstream.mock.callCount(), 0);
  game.display_clock = "0:30";
  await routeApiRequest(event);
  assert.equal(upstream.mock.callCount(), 1);
});

test("unavailable, wrong-week, empty or partial ESPN results preserve the last score and timestamp", async () => {
  const game = setup(300_000);
  const partial = board(game.kickoff_at);
  partial.events[0].competitions[0].competitors[0].score = "";
  for (const data of [null, { ...board(game.kickoff_at), week: { number: 9 } }, { events: [] }, partial]) {
    const upstream = mock.method(globalThis, "fetch", async () => data ? Response.json(data) : new Response(null, { status: 503 }));
    const res = await routeApiRequest(event);
    const answer = JSON.parse(res.body);
    assert.equal(answer.stale, true);
    assert.equal(answer.updatedAt, Date.parse(game.updated_at));
    assert.equal(answer.games[0].awayScore, 10);
    assert.equal(res.headers["Cache-Control"], "private, no-store");
    assert.equal(upstream.mock.callCount(), 1);
    const compact = await routeApiRequest(scoreEvent);
    const scores = JSON.parse(compact.body);
    assert.equal(compact.headers["Cache-Control"], "private, no-store");
    assert.equal(scores.stale, true);
    assert.equal(scores.updatedAt, answer.updatedAt);
    assert.equal(applyGameScores(answer.games, answer.slateVersion, scores)?.[0].awayScore, 10);
    upstream.mock.restore();
  }
  assert.ok(fake.queries.every((q) => q.sql.startsWith("select")));
});

test("database failure uses one ESPN call and no odds lookups", async () => {
  setup(0);
  fake = installFakeDb(() => { throw new Error("database down"); });
  const upstream = mock.method(globalThis, "fetch", async () => Response.json(board(new Date().toISOString())));
  const [res, compact] = await Promise.all([event, scoreEvent].map(routeApiRequest));
  const full = JSON.parse(res.body);
  const scores = JSON.parse(compact.body);
  assert.equal(full.source, "espn");
  assert.equal(scores.source, "espn");
  assert.equal(applyGameScores(full.games, full.slateVersion, scores)?.[0].awayScore, 17);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(res.headers["Cache-Control"], "private, no-store");
  assert.equal(compact.headers["Cache-Control"], "private, no-store");
});

test("optional backup matches both teams and kickoff and never writes a final or replaces a line", async () => {
  const game = setup(300_000);
  process.env.BALLDONTLIE_API_KEY = "test-key";
  const match = {
    home_team: { abbreviation: "NYJ" }, visitor_team: { abbreviation: "BUF" },
    date: game.kickoff_at, updated_at: new Date().toISOString(), status_state: "final",
    visitor_team_score: 24, home_team_score: 14,
  };
  mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.hostname !== "api.balldontlie.io") return Response.json({ events: [] });
    assert.deepEqual(init.headers, { Authorization: "test-key" });
    return Response.json({ data: [
      { ...match, visitor_team: { abbreviation: "KC" }, visitor_team_score: 99 },
      { ...match, date: "2024-01-01", visitor_team_score: 98 }, match,
    ] });
  });
  const res = await routeApiRequest(event);
  const result = JSON.parse(res.body).games[0];
  assert.equal(result.awayScore, 24);
  assert.equal(result.status, "in_progress");
  assert.equal(result.atsResult, null);
  assert.equal(result.displayClock, null);
  assert.equal(result.favoriteSide, "away");
  assert.ok(fake.queries.every((q) => q.sql.startsWith("select")));
});

test("a failed bootstrap does not retry ESPN or trigger odds lookups", async () => {
  setup(0);
  fake = installFakeDb();
  const upstream = mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const res = await routeApiRequest(event);
  assert.equal(res.statusCode, 502);
  assert.equal(res.headers["Cache-Control"], "private, no-store");
  assert.equal(upstream.mock.callCount(), 1);
});

test("the bootstrap board is still usable when a database write fails", async () => {
  setup(0);
  fake = installFakeDb(({ sql }) => {
    if (sql.startsWith("insert")) throw new Error("write failed");
    return [];
  });
  // Keep the fixture past line lock regardless of the weekday this test runs.
  const upstream = mock.method(globalThis, "fetch", async () => Response.json(board("2020-11-01T18:00:00Z")));
  const res = await routeApiRequest(event);
  assert.equal(res.statusCode, 200);
  const result = JSON.parse(res.body);
  assert.equal(result.source, "espn");
  assert.equal(result.games[0].awayScore, 17);
  assert.equal(upstream.mock.callCount(), 1);
  assert.ok(fake.queries.some((q) => q.sql.startsWith("insert")));
});
