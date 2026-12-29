// A followed tennis player's next tournament, from the news (Parth, 13 Oct 2026, from the 14 Oct edition)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateEdition } from "../scripts/validate.mjs";
import { tennisLeads } from "../lib/pool.js";

const cfg = JSON.parse(readFileSync(new URL("../config/house.json", import.meta.url), "utf8"));
const base = JSON.parse(readFileSync(new URL("../content/editions/2026-10-13.json", import.meta.url), "utf8"));
const tennisErrs = E => validateEdition(E).errors.filter(e => /^tennis:/.test(e));
const withNext = next_event => {
  const E = structuredClone(base); E.date = "2026-10-14";
  E.tennis.players[0].next_event = next_event;
  return E;
};

test("tennis next event: reports of a followed player's plans are leads; other news about him is not", () => {
  const items = [
    { title: "Alcaraz confirms he will play the Paris Masters", outlet: "BBC", url: "https://b/1" },
    { title: "Djokovic withdraws from Paris to end his season", outlet: "ESPN", url: "https://e/2" },
    { title: "Zizou Bergs stuns Carlos Alcaraz in Shanghai", outlet: "ESPN", url: "https://e/3" },
    { title: "Sinner confirms he will play Paris", outlet: "ESPN", url: "https://e/4" },
  ];
  const L = tennisLeads({ items }, cfg);
  // (29 Dec 2026) a match report is a lead too, marked "match"; plans reports are "plans"
  assert.deepEqual(L.map(l => [l.player, l.url, l.kind]), [["Carlos Alcaraz", "https://b/1", "plans"], ["Carlos Alcaraz", "https://e/3", "match"], ["Novak Djokovic", "https://e/2", "plans"]]);
  assert.ok(L.every(l => /^t-(alcaraz|djokovic)-\d$/.test(l.id)));
});

test("tennis next event: a printed one names its event, start, outlet and link, and has a row in the table", () => {
  assert.deepEqual(tennisErrs(withNext({ text: "Paris Masters, from 26 October" })), [], "an old-style line is left alone");
  assert.ok(tennisErrs(withNext({ text: "Paris Masters, from 26 October", event: "Paris Masters" })).some(e => /needs starts, source, url/.test(e)));
  const full = { text: "Paris Masters, from Monday 26 October (confirmed)", event: "Rolex Paris Masters", starts: "2026-10-26", source: "BBC", url: "https://b/1" };
  assert.ok(tennisErrs(withNext(full)).some(e => /needs a row in tennis.events/.test(e)));
  const E = withNext(full); E.tennis.events.push({ name: "Paris Masters", dates: "26 Oct to 1 Nov", place: "Paris" });
  assert.deepEqual(tennisErrs(E), []);
  const old = withNext({ ...full, starts: "2026-10-10" }); old.tennis.events.push({ name: "Paris Masters", dates: "x" });
  assert.ok(tennisErrs(old).some(e => /began on 2026-10-10/.test(e)));
  const far = withNext({ ...full, starts: "2027-05-24" }); far.tennis.events.push({ name: "Paris Masters", dates: "x" });
  assert.ok(tennisErrs(far).some(e => /four months off/.test(e)));
});

test("tennis (29 Dec 2026): match reports, exhibitions included, are leads; other news about the player is not", () => {
  const items = [
    "No break point conceded and still in dazzling form: Musetti beats Alcaraz and reaches the Six Kings Slam final",
    "Zverev falls to Djokovic again: the Serbian beats the world No. 1 and meets Musetti in the Six Kings Slam final",
    "Q&A: The Man Behind Spain's Proposed €220 Million Alcaraz Space Lab",
    "Carlos Alcaraz Admits Roger Federer Inspired the Creative Side of His Tennis",
  ].map((title, i) => ({ title, url: `https://x/${i}`, outlet: "Tennis Majors" }));
  const L = tennisLeads({ items }, cfg);
  assert.deepEqual(L.map(l => [l.player, l.kind, l.url]), [["Carlos Alcaraz", "match", "https://x/0"], ["Novak Djokovic", "match", "https://x/1"]]);
});

test("tennis (29 Dec 2026): the paper's match from the news feeds the live key where ESPN has none, never a guessed time", async () => {
  const { paperMatches } = await import("../lib/trial.js");
  const E = { tennis: { players: [
    { name: "Novak Djokovic", next_match: { text: "Six Kings Slam final v Musetti, Wednesday, time TBC", event: "Six Kings Slam", round: "Final", opponent: "Lorenzo Musetti", date: "2026-12-30", source: "Tennis Majors", url: "https://tm/2" } },
    { name: "Carlos Alcaraz", last_match: { text: "Lost to Musetti", event: "Six Kings Slam", round: "Semi-final", opponent: "Lorenzo Musetti", won: false, score: "6-4 6-3", date: "2026-12-28", source: "Tennis Majors", url: "https://tm/1" } }] } };
  const now = Date.parse("2026-12-29T09:00:00Z");
  const dj = paperMatches({ name: "Novak Djokovic", next: null, last: null }, E, now);
  assert.equal(dj.next.tbd, true, "no agreed time: to be confirmed");
  assert.equal(dj.next.source, "Tennis Majors");
  const al = paperMatches({ name: "Carlos Alcaraz", next: null, last: null }, E, now);
  assert.equal(al.last.won, false);
  assert.equal(al.last.note, "Lorenzo Musetti bt Carlos Alcaraz 6-4 6-3", "the Sport app reads the sets after 'bt', winner first");
  // ESPN's own match always wins
  const espn = { event: "Brisbane", when_utc: "2026-12-31T02:00:00Z", opponent: "X" };
  assert.equal(paperMatches({ name: "Novak Djokovic", next: espn, last: null }, E, now).next, espn);
  // a day after the match the paper's line is gone
  assert.equal(paperMatches({ name: "Novak Djokovic", next: null, last: null }, E, Date.parse("2026-12-31T00:00:00Z")).next, null);
  const src = readFileSync(new URL("../lib/trial.js", import.meta.url), "utf8");
  assert.match(src, /return paperMatches\(\{ \.\.\.p, backup/);
});

test("tennis (29 Dec 2026): the validator answers every match report and refuses yesterday's note", () => {
  const v = readFileSync(new URL("../scripts/validate.mjs", import.meta.url), "utf8");
  assert.match(v, /NEWS_FROM = "2026-12-30"/);
  assert.match(v, /reports a match of \$\{l\.player\}'s \(exhibitions count\)/);
  assert.match(v, /note is yesterday's word for word/);
  assert.match(v, /print a time only when two outlets agree/);
  const desk = readFileSync(new URL("../docs/DESK.md", import.meta.url), "utf8");
  assert.match(desk, /Matches from the news, exhibitions included/);
});

test("tennis (29 Dec 2026): the schema takes a last_match and a next_match from the news", () => {
  const E = JSON.parse(readFileSync(new URL("../content/editions/2026-12-29.json", import.meta.url), "utf8"));
  assert.ok(E.tennis.players.some(p => p.last_match) && E.tennis.players.some(p => p.next_match?.source));
  E.tennis.players[1].next_match.time_sources = ["Tennis Majors", "Sky Sports"];
  assert.deepEqual(validateEdition(E).errors.filter(e => /^schema/.test(e)), []);
});
