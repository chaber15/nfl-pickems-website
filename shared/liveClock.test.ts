import assert from "node:assert/strict";
import { test } from "node:test";
import { clockEstimateLimit, closeToHalfEnd, formatLiveClockLabel, parseClockToSeconds } from "./liveClock";

const clock = { status: "in_progress", period: 4, displayClock: "0:30" };

test("a stopped 0:30 stays there until the next reported time, including a move to 0:23", () => {
  for (const displayClock of ["2:00", "0:30", "0:23", "0:01", "0:00"]) {
    for (const period of [2, 4, 5]) {
      const sample = { ...clock, displayClock, period };
      assert.equal(closeToHalfEnd(sample), true);
      assert.equal(clockEstimateLimit(sample), 0);
    }
  }
});

test("interpolation stops at the next poll, stoppage, two-minute warning or end of quarter", () => {
  const running = { ...clock, displayClock: "8:14" };
  assert.equal(clockEstimateLimit(running), 15);
  assert.equal(clockEstimateLimit({ ...clock, displayClock: "2:06" }), 6);
  assert.equal(clockEstimateLimit({ ...clock, period: 3, displayClock: "0:33" }), 3);
  assert.equal(clockEstimateLimit({ ...clock, displayClock: "3:67" }), 0);
  for (const statusDetail of ["Timeout", "Time out", "Review", "Halftime", "End of Q3", "Injury"]) {
    assert.equal(clockEstimateLimit({ ...running, statusDetail }), 0);
  }
});

test("rejects clocks longer than a quarter and invalid reported periods", () => {
  assert.equal(parseClockToSeconds("15:00"), 900);
  assert.equal(parseClockToSeconds("15:01"), null);
  assert.equal(parseClockToSeconds("1:60"), null);
  assert.equal(clockEstimateLimit({ ...clock, period: 2.5, displayClock: "8:14" }), 0);
});

test("overtime activates fast polling from status detail while period breaks pause it", () => {
  const overtime = { ...clock, period: null, statusDetail: "OT · Review" };
  assert.equal(closeToHalfEnd(overtime), true);
  assert.equal(clockEstimateLimit(overtime), 0);
  assert.equal(formatLiveClockLabel(overtime), "OT 0:30");
  assert.equal(closeToHalfEnd({ ...overtime, period: 5, statusDetail: "End of OT" }), false);
});
