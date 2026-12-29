// Seasons (Parth, 29 Dec 2026: "it should not keep talking about something that is already over or finished").
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { seasonsOf, staleTalk, parseLeagues, seasonLines } from "../lib/season.js";
import { standingsOf } from "../lib/tv-saver.js";
import { validateEdition } from "../scripts/validate.mjs";

const C = JSON.parse(readFileSync("config/house.json", "utf8"));
const D = 864e5, at = s => Date.parse(s);
const row = (rank, team, played, points) => ({ rank, team, short: team, played, points });
const table = played => Array.from({ length: 20 }, (_, i) => row(i + 1, i === 1 ? "Real Madrid" : i === 0 ? "Barcelona" : `Club ${i}`, played, 90 - i * 3));
const f1 = (over, last = "2026-12-06T13:00:00Z") => ({
  f1_next: { value: over ? { season: "2026", season_over: true } : { season: "2026", race: { date: "2026-12-06T13:00:00Z" } } },
  f1_last: { value: { date: last } },
  f1_standings: { value: { season: "2026", drivers: [{ pos: 1, name: "Andrea Kimi Antonelli", shown: "Kimi Antonelli", points: 442 }, { pos: 2, name: "Max Verstappen", points: 341 }] } },
});
const stage = (list, k) => list.find(x => x.key === k)?.stage;

test("seasons: F1 is just finished for three days after the last race, then off-season", () => {
  assert.equal(stage(seasonsOf(f1(true), C, at("2026-12-08T09:00:00Z")), "f1"), "wrap");
  const off = seasonsOf(f1(true), C, at("2026-12-29T09:00:00Z"));
  assert.equal(stage(off, "f1"), "off");
  assert.match(off.find(x => x.key === "f1").final, /Verstappen finished 2nd in 2026 on 341 points; Kimi Antonelli champion/);
  assert.equal(stage(seasonsOf(f1(false), C, at("2026-11-29T09:00:00Z")), "f1"), "in_season");
});

test("seasons: La Liga from the table: every game played is finished; none played with a fixture near is the build-up; a partial table is never finished", () => {
  const fb = d => ({ football: { value: { next: [{ competition: "La Liga", date: d }], last: { competition: "La Liga", date: "2027-05-23T19:00Z" } } } });
  assert.equal(stage(seasonsOf({ laliga_table: { value: { rows: table(38) } }, ...fb("2027-08-15T19:00Z") }, C, at("2027-05-25T09:00:00Z")), "laliga"), "wrap");
  assert.equal(stage(seasonsOf({ laliga_table: { value: { rows: table(38) } }, ...fb("2027-08-15T19:00Z") }, C, at("2027-06-20T09:00:00Z")), "laliga"), "off");
  assert.equal(stage(seasonsOf({ laliga_table: { value: { rows: table(0) } }, ...fb("2027-08-15T19:00Z") }, C, at("2027-08-05T09:00:00Z")), "laliga"), "build_up");
  assert.equal(stage(seasonsOf({ laliga_table: { value: { rows: table(18) } } }, C, at("2026-12-29T09:00:00Z")), "laliga"), "in_season");
  assert.equal(stage(seasonsOf({ laliga_table: { value: { rows: table(38).slice(0, 3) } } }, C, at("2027-05-25T09:00:00Z")), "laliga"), "in_season");
});

test("seasons: Madrid knocked out of a cup is one past-tense line for three days, then nothing", () => {
  const ko = { club_knockouts: { value: { rounds: [{ cup: "Champions League", round: "Quarter-finals", to: "2027-04-14T19:00Z", ties: [{ ours: true, state: "done", through: "Arsenal", legs: [{ date: "2027-04-14T19:00Z" }] }] }] } } };
  const day1 = seasonsOf(ko, C, at("2027-04-15T09:00:00Z")).find(x => x.key === "champions_league");
  assert.equal(day1.stage, "out");
  assert.match(day1.line, /Real Madrid out of the Champions League in the quarter-finals, to Arsenal/);
  assert.equal(stage(seasonsOf(ko, C, at("2027-04-25T09:00:00Z")), "champions_league"), "off");
});

test("seasons: the IPL from its dates: build-up 14 days before, in season, three days of wrap, then off", () => {
  const L = { cricket_leagues: { value: { leagues: [{ key: "ipl", league: "Indian Premier League", season: "2027", start: "2027-03-27", end: "2027-05-30" }] } } };
  const s = d => seasonsOf(L, C, at(d)).find(x => x.key === "ipl");
  assert.equal(s("2027-03-01T09:00:00Z").stage, "off");
  assert.equal(s("2027-03-20T09:00:00Z").stage, "build_up");
  assert.equal(s("2027-04-10T09:00:00Z").stage, "in_season");
  assert.equal(s("2027-04-10T09:00:00Z").team, "Royal Challengers Bengaluru");
  assert.equal(s("2027-06-01T09:00:00Z").stage, "wrap");
  assert.equal(s("2027-06-10T09:00:00Z").stage, "off");
});

test("seasons: Cricbuzz's league schedule gives the IPL's dates", () => {
  const html = `<a href="/cricket-series/9249/indian-premier-league-2027">Indian Premier League 2027 Matches 27 Mar 2027 - 30 May 2027</a>`;
  assert.deepEqual(parseLeagues(html, [{ key: "ipl", league: "Indian Premier League" }], at("2026-12-29")), [{ key: "ipl", league: "Indian Premier League", season: "2027", start: "2027-03-27", end: "2027-05-30" }]);
});

test("seasons: a present-tense table line is caught for a finished competition, the past tense passes", () => {
  const off = [{ key: "f1", label: "Formula One", stage: "off" }], on = [{ key: "f1", label: "Formula One", stage: "in_season" }];
  assert.equal(staleTalk("Max Verstappen sits second in the drivers' championship on 341 points, 101 behind leader Kimi Antonelli.", off).length, 1);
  assert.equal(staleTalk("Antonelli leads the drivers’ standings.", off).length, 1);
  assert.equal(staleTalk("Verstappen finished second in the drivers' championship.", off).length, 0);
  assert.equal(staleTalk("Verstappen signs a new contract with Red Bull.", off).length, 0);
  assert.equal(staleTalk("Max Verstappen sits second in the drivers' championship.", on).length, 0);
  assert.match(seasonLines(off).join(), /Formula One: off-season: no standings/);
});

test("seasons: the TV's Where you stand shows a finished F1 season as a past result", () => {
  const rows = standingsOf({ ...f1(true), laliga_table: { value: { rows: table(18) } } }, C, at("2026-12-29T09:00:00Z"));
  const F = rows.find(r => r.label === "F1");
  assert.equal(F.runs.map(r => r.t).join(""), "Verstappen 2026: 2nd · 341 pts");
  assert.equal(F.note, "Antonelli champion");
  const live = standingsOf(f1(false), C, at("2026-11-29T09:00:00Z")).find(r => r.label === "F1");
  assert.equal(live.note, "101 behind Antonelli");
});

test("seasons: the validator refuses an off-season table line from the 30 Dec edition", () => {
  const E = JSON.parse(readFileSync("content/editions/2026-12-29.json", "utf8"));
  const brief = { id: "f1-x", headline: "Verstappen sits second in the drivers' championship", text: "Max Verstappen sits second in the drivers' championship, 101 behind the leader.", sources: [{ label: "x", url: "https://example.com/x" }] };
  const mk = date => ({ ...E, date, sections: { ...E.sections, paddock: { ...(E.sections.paddock || {}), briefs: [brief] } } });
  assert.ok(validateEdition(mk("2026-12-30")).errors.some(e => /^seasons: .*Formula One is in its off-season/.test(e)));
  assert.ok(!validateEdition(mk("2026-12-29")).errors.some(e => /^seasons:/.test(e)));
});
