import { test } from "node:test";
import assert from "node:assert/strict";
import { extractOdds, mapStatus, mapWithConcurrency, parseEvent, statusDetailFor } from "./espnClient.ts";
import { clockEstimateLimit, formatLiveClockLabel } from "./liveClock.ts";

test("mapStatus: final only when completed or STATUS_FINAL*", () => {
  assert.equal(mapStatus("STATUS_FINAL", true, "post"), "final");
  assert.equal(mapStatus("STATUS_FINAL", undefined, "post"), "final");
  assert.equal(mapStatus("STATUS_FINAL_OVERTIME", false, "post"), "final");
  assert.equal(mapStatus(undefined, true, "post"), "final");
  // state "post" alone is not final
  assert.equal(mapStatus("STATUS_SOMETHING", false, "post"), "scheduled");
});

test("mapStatus: postponed / canceled / suspended / delayed-before-kickoff → scheduled", () => {
  assert.equal(mapStatus("STATUS_POSTPONED", false, "post"), "scheduled");
  assert.equal(mapStatus("STATUS_CANCELED", false, "post"), "scheduled");
  assert.equal(mapStatus("STATUS_CANCELED", true, "post"), "scheduled");
  assert.equal(mapStatus("STATUS_SUSPENDED", false, "in"), "scheduled");
  assert.equal(mapStatus("STATUS_DELAYED", false, "pre"), "scheduled");
  assert.equal(mapStatus("STATUS_RAIN_DELAY", false, "in"), "in_progress");
});

test("mapStatus: in progress", () => {
  assert.equal(mapStatus("STATUS_IN_PROGRESS", false, "in"), "in_progress");
  assert.equal(mapStatus("STATUS_HALFTIME", false, "in"), "in_progress");
  assert.equal(mapStatus("STATUS_END_PERIOD", false, "in"), "in_progress");
  assert.equal(mapStatus(undefined, false, "in"), "in_progress");
  assert.equal(mapStatus("STATUS_SCHEDULED", false, "pre"), "scheduled");
});

test("statusDetailFor keeps ESPN's postponed / canceled text", () => {
  assert.equal(statusDetailFor("STATUS_POSTPONED", "post", null, "Postponed", "Postponed"), "Postponed");
  assert.equal(statusDetailFor("STATUS_CANCELED", "post", null, "Canceled", undefined), "Canceled");
  assert.equal(statusDetailFor("STATUS_CANCELED", "post", null, undefined, undefined), "Canceled");
  assert.equal(statusDetailFor("STATUS_HALFTIME", "in", 2, "Halftime"), "Halftime");
  assert.equal(statusDetailFor("STATUS_IN_PROGRESS", "in", 5, "10:00 - OT"), "OT");
  // "Not started"-style text must not be mistaken for OT
  assert.equal(statusDetailFor("STATUS_SCHEDULED", "pre", 0, "Not started"), "Not started");
});

test("extractOdds: favorite flags, sign inference, pick'em", () => {
  assert.deepEqual(
    extractOdds({ spread: -5.5, homeTeamOdds: { favorite: true }, awayTeamOdds: { favorite: false } }),
    { spread: 5.5, favoriteSide: "home", oddsAway: null, oddsHome: null },
  );
  // No flags: ESPN's spread is home-perspective
  assert.equal(extractOdds({ spread: 2.5 }).favoriteSide, "away");
  assert.equal(extractOdds({ spread: -3 }).favoriteSide, "home");
  // Pick'em: spread 0, no favorite → home nominal favorite at 0
  assert.deepEqual(extractOdds({ spread: 0 }), { spread: 0, favoriteSide: "home", oddsAway: null, oddsHome: null });
  assert.deepEqual(extractOdds({ details: "EVEN" }).spread, 0);
  // Garbage spread → null, not NaN
  assert.deepEqual(extractOdds({ spread: "n/a" as unknown as number }), {
    spread: null,
    favoriteSide: null,
    oddsAway: null,
    oddsHome: null,
  });
  // Juice parsed from current.spread.american, EVEN → +100
  const juiced = extractOdds({
    spread: -1,
    homeTeamOdds: { favorite: true, current: { spread: { american: "EVEN" } } },
    awayTeamOdds: { current: { spread: { american: "-120" } } },
  });
  assert.equal(juiced.oddsHome, 100);
  assert.equal(juiced.oddsAway, -120);
});

const baseEvent = {
  id: "1",
  date: "2026-09-27T17:00Z",
  season: { type: 2 },
  week: { number: 3 },
  competitions: [
    {
      id: "1",
      date: "2026-09-27T17:00Z",
      competitors: [
        { homeAway: "home" as const, team: { displayName: "Home", abbreviation: "HOM" }, score: "21" },
        { homeAway: "away" as const, team: { displayName: "Away", abbreviation: "AWY" }, score: "" },
      ],
      odds: [{ spread: -3, homeTeamOdds: { favorite: true } }],
      status: { period: 4, type: { name: "STATUS_POSTPONED", state: "post", completed: false, description: "Postponed" } },
    },
  ],
};

test("parseEvent: postponed game is scheduled, not graded, keeps label; bad score → undefined", () => {
  const g = parseEvent(baseEvent)!;
  assert.equal(g.status, "scheduled");
  assert.equal(g.atsResult, null);
  assert.equal(g.statusDetail, "Postponed");
  assert.equal(g.homeScore, 21);
  assert.equal(g.awayScore, undefined);
  assert.equal(g.spread, 3);
  assert.equal(g.favoriteSide, "home");
});

test("parseEvent: malformed events are skipped, not thrown", () => {
  assert.equal(parseEvent({ ...baseEvent, competitions: [] }), null);
  assert.equal(parseEvent({ ...baseEvent, competitions: undefined }), null);
  assert.equal(
    parseEvent({ ...baseEvent, competitions: [{ ...baseEvent.competitions[0]!, competitors: undefined }] }),
    null,
  );
  assert.equal(
    parseEvent({ ...baseEvent, competitions: [{ ...baseEvent.competitions[0]!, date: "", }], date: "garbage" }),
    null,
  );
});

test("parseEvent: final game is graded against the spread", () => {
  const g = parseEvent({
    ...baseEvent,
    competitions: [
      {
        ...baseEvent.competitions[0]!,
        competitors: [
          { homeAway: "home", team: { displayName: "Home", abbreviation: "HOM" }, score: "24" },
          { homeAway: "away", team: { displayName: "Away", abbreviation: "AWY" }, score: "20" },
        ],
        status: { period: 4, type: { name: "STATUS_FINAL", state: "post", completed: true } },
      },
    ],
  })!;
  assert.equal(g.status, "final");
  assert.equal(g.atsResult, "favorite");
});

test("mapWithConcurrency keeps order and caps parallelism", async () => {
  let inFlight = 0;
  let peak = 0;
  const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14, 16, 18]);
  assert.equal(peak, 4);
  assert.deepEqual(await mapWithConcurrency([], 4, async (n: number) => n), []);
});

test("buildBoard: odds fallback honours oddsDeadlineMs (spent → no lookups; in budget → lookups)", async () => {
  const { buildBoard } = await import("./espnClient.ts");
  const mkEvent = (id: string) => ({
    id,
    date: "2026-10-25T17:00Z",
    competitions: [
      {
        id,
        date: "2026-10-25T17:00Z",
        competitors: [
          { homeAway: "away", team: { displayName: "A", abbreviation: "A" } },
          { homeAway: "home", team: { displayName: "H", abbreviation: "H" } },
        ],
        odds: [{ spread: -3 }], // no juice → needs fallback
        status: { type: { name: "STATUS_SCHEDULED", state: "pre", completed: false } },
      },
    ],
  });
  const data = { season: { type: 2, year: 2026 }, week: { number: 8 }, events: [mkEvent("1"), mkEvent("2"), mkEvent("3")] } as unknown as Parameters<typeof buildBoard>[0];
  const original = globalThis.fetch;
  let oddsCalls = 0;
  globalThis.fetch = (async () => {
    oddsCalls++;
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    // Request started 10 s ago with a 5 s budget → already spent.
    const late = await buildBoard(data, 2, 8, { oddsDeadlineMs: 5000 }, Date.now() - 10_000);
    assert.equal(oddsCalls, 0);
    assert.equal(late.games.length, 3);
    assert.equal(late.games[0]!.spread, 3); // embedded odds kept

    await buildBoard(data, 2, 8, { oddsDeadlineMs: 5000 }, Date.now());
    assert.equal(oddsCalls, 3);

    oddsCalls = 0;
    await buildBoard(data, 2, 8, {}, Date.now() - 10_000); // no deadline → unbounded
    assert.equal(oddsCalls, 3);
  } finally {
    globalThis.fetch = original;
  }
});

function liveSample(overrides: Partial<NonNullable<Parameters<typeof parseEvent>[0]["competitions"]>[number]> = {}) {
  return parseEvent({
    ...baseEvent,
    competitions: [{
      ...baseEvent.competitions[0],
      status: { period: 2, displayClock: "11:28", type: { name: "STATUS_IN_PROGRESS", state: "in", shortDetail: "11:28 - 2nd" } },
      ...overrides,
    }],
  })!;
}

test("scoreboard timeout plays stop an ordinary clock without overriding halftime", () => {
  const situation = { lastPlay: { type: { text: "Timeout" }, text: "Timeout #1 by TB at 11:28." } };
  const timeout = liveSample({ situation });
  assert.equal(clockEstimateLimit(timeout), 0);
  assert.equal(formatLiveClockLabel(timeout), "Q2 11:28 · Timeout");
  const halftime = liveSample({ situation, status: { period: 2, type: { name: "STATUS_HALFTIME", state: "in" } } });
  assert.equal(formatLiveClockLabel(halftime), "Halftime");
  const overtime = liveSample({ situation, status: { displayClock: "8:30", type: { name: "STATUS_OVERTIME", state: "in" } } });
  assert.equal(overtime.statusDetail, "OT · Timeout");
  assert.equal(formatLiveClockLabel(overtime), "OT 8:30 · Timeout");
});

test("scoreboard incomplete passes, scores and explicit administrative plays freeze the clock", () => {
  const cases = [
    [{ type: { text: "Pass Incompletion" } }, "Incomplete pass"],
    [{ text: "(Shotgun) A.Player pass incomplete short left to B.Player." }, "Incomplete pass"],
    [{ text: "A.Player spiked the ball to stop the clock." }, "Incomplete pass"],
    [{ scoringPlay: true }, "Scoring play"],
    [{ scoreValue: 3 }, "Scoring play"],
    [{ type: { text: "Rushing Touchdown" } }, "Scoring play"],
    [{ text: "A.Player 38 yard field goal is GOOD, Center-B.Player, Holder-C.Player." }, "Scoring play"],
    [{ type: { text: "Official Replay Review" } }, "Review"],
    [{ text: "The Replay Official is reviewing the ruling on the field." }, "Review"],
    [{ text: "Two-Minute Warning." }, "Two-minute warning"],
    [{ type: { text: "Injury Timeout" } }, "Injury timeout"],
  ] as const;

  for (const [lastPlay, detail] of cases) {
    const game = liveSample({ situation: { lastPlay } });
    assert.equal(game.statusDetail, detail);
    assert.equal(clockEstimateLimit(game), 0);
  }
});

test("active status metadata overrides last play while period breaks and finals retain their status", () => {
  const situation = { lastPlay: { type: { text: "Pass Incompletion" } } };
  const status = { period: 4, displayClock: "8:14" };
  for (const type of [
    { name: "STATUS_REVIEW", state: "in", shortDetail: "8:14 - 4th" },
    { name: "STATUS_IN_PROGRESS", state: "in", shortDetail: "8:14 - 4th", detail: "Under Review" },
    { name: "STATUS_IN_PROGRESS", state: "in", shortDetail: "8:14 - 4th", description: "Review" },
  ]) {
    const game = liveSample({ status: { ...status, type }, situation });
    assert.equal(game.statusDetail, "Review");
    assert.equal(clockEstimateLimit(game), 0);
  }
  const delay = liveSample({ status: { ...status, type: { name: "STATUS_RAIN_DELAY", state: "in" } }, situation });
  assert.equal(delay.statusDetail, "Delay");
  assert.equal(clockEstimateLimit(delay), 0);

  const endOfRegulation = liveSample({
    status: { ...status, type: { name: "STATUS_IN_PROGRESS", state: "in", shortDetail: "0:00 - 4th", detail: "0:00 - End of Regulation" } },
    situation,
  });
  assert.equal(endOfRegulation.statusDetail, "End of Regulation");
  const final = liveSample({ status: { period: 5, type: { name: "STATUS_FINAL", completed: true } }, situation });
  assert.equal(final.status, "final");
  assert.equal(final.statusDetail, "OT");
});

test("ambiguous plays and plays from another clock reading leave interpolation enabled", () => {
  const plays = [
    { type: { text: "Rush" }, text: "A.Player up the middle for 4 yards." },
    { type: { text: "Pass Reception" }, text: "A.Player pass short left for 5 yards. The Replay Official reviewed the spot, and the ruling stands." },
    { type: { text: "Replay Review" }, text: "The replay ruling was confirmed." },
    { type: { text: "Pass Incompletion" }, text: "A.Player pass incomplete. PENALTY on DEF, Holding." },
    { type: { text: "Rushing Touchdown" }, text: "A.Player runs for a touchdown. The play was overturned." },
    { type: { text: "Penalty" }, text: "PENALTY on OFF, Delay of Game." },
    { type: { text: "Pass Incompletion" }, period: { number: 1 } },
    { type: { text: "Pass Incompletion" }, clock: { displayValue: "11:35" } },
    { type: { text: "No Touchdown" } },
  ];
  for (const lastPlay of plays) {
    const game = liveSample({ situation: { lastPlay } });
    assert.equal(game.statusDetail, "11:28 - 2nd");
    assert.equal(clockEstimateLimit(game), 15);
  }
});

test("runner out of bounds holds the clock in the fourth quarter below five minutes", () => {
  const situation = { lastPlay: { type: { text: "Pass Reception" }, text: "A.Player pass short left to B.Player pushed ob at DEF 20." } };
  for (const [period, displayClock, limit] of [[3, "4:59", 15], [4, "5:00", 15], [4, "4:59", 0]] as const) {
    const game = liveSample({ status: { period, displayClock, type: { name: "STATUS_IN_PROGRESS" } }, situation });
    assert.equal(clockEstimateLimit(game), limit);
  }
  const looseBall = liveSample({
    status: { period: 4, displayClock: "4:59", type: { name: "STATUS_IN_PROGRESS" } },
    situation: { lastPlay: { type: { text: "Fumble" }, text: "A.Player FUMBLES, ball went out of bounds at DEF 20." } },
  });
  assert.equal(clockEstimateLimit(looseBall), 15);
});
