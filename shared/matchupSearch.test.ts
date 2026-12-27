import assert from "node:assert/strict";
import { test } from "node:test";
import { matchupSearch } from "./matchupSearch";

const teams = { awayTeam: "Washington Commanders", homeTeam: "Philadelphia Eagles" };

test("the Google search contains only both full team names and the Eastern game date", () => {
  const { href, label } = matchupSearch({ ...teams, kickoffAt: "2027-01-11T04:30:00Z" });
  const url = new URL(href);

  assert.equal(url.origin + url.pathname, "https://www.google.com/search");
  assert.deepEqual([...url.searchParams], [["q", "Washington Commanders at Philadelphia Eagles January 10, 2027"]]);
  assert.equal(label, "Search Google for Washington Commanders at Philadelphia Eagles on January 10, 2027 (opens in a new tab)");
});

test("the Eastern date uses daylight saving time for fall kickoffs", () => {
  const { href } = matchupSearch({ ...teams, kickoffAt: "2026-09-14T04:30:00Z" });

  assert.equal(new URL(href).searchParams.get("q"), "Washington Commanders at Philadelphia Eagles September 14, 2026");
});
