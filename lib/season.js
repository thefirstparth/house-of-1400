// Where each followed competition is in its year (Parth, 29 Dec 2026: "it should not keep talking about something that
// is already over or finished"). One answer for the paper, the podcast, the TV and the 1400 app, worked out each time
// from the feeds they already read; no dates are written in advance.
//
// Stages, and what may be said in each (config seasons; docs/DESK.md, Seasons):
//   build_up   the last `buildup_days` (14) before it starts: the start, squads, the first fixture; never last
//              season's table
//   in_season  results, fixtures and the table, in the present tense
//   out        a followed team is knocked out and the competition goes on: one past-tense line for `wrap_days`, then
//              nothing about that competition's table, odds or fixtures
//   wrap       it ended within `wrap_days` (3): past tense only ("finished second"), the champion
//   off        nothing about standings; real news only (contracts, transfers, launches)
//
// seasonsOf(data, cfg, now): data is the live layer's values by key (a snapshot's or the live answers), each either
// { value } or the value itself.

const D = 864e5;
const val = (data, k) => { const x = data?.[k]; return x && typeof x === "object" && "value" in x ? x.value : x || null; };
const ms = x => (x ? Date.parse(x) : NaN);
const ord = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
const lastName = n => String(n || "").split(" ").pop();

// after an end: wrap for W days, then off (or build_up once the next start is within B days)
function afterEnd(end, nextStart, now, W, B) {
  if (Number.isFinite(end) && now - end <= W * D) return "wrap";
  if (Number.isFinite(nextStart) && nextStart - now <= B * D && nextStart > now) return "build_up";
  return "off";
}

export function seasonsOf(data, cfg, now = Date.now()) {
  const S = cfg.seasons || {}, W = S.wrap_days ?? 3, B = S.buildup_days ?? 14, F = cfg.follows || {}, out = [];
  const put = (key, label, stage, extra = {}) => out.push({ key, label, stage, ...extra });

  // F1: Jolpica's calendar says when the season is over; the last race is its end
  const N = val(data, "f1_next"), L = val(data, "f1_last"), ST = val(data, "f1_standings");
  if (N || L) {
    const drv = F.f1_driver?.name, ds = ST?.drivers || [], me = ds.find(d => d.name === drv), champ = ds.find(d => d.pos === 1);
    const final = me ? `${lastName(drv)} finished ${ord(me.pos)} in ${ST.season} on ${me.points} points${champ && champ !== me ? `; ${champ.shown || champ.name} champion` : ""}` : null;
    if (N?.season_over) {
      const nextStart = N.next_season && N.race ? ms(N.race.date || N.race.sessions?.[0]?.start) : NaN;
      put("f1", "Formula One", afterEnd(ms(L?.date), nextStart, now, W, B), { season: N.season || ST?.season, ended: L?.date || null, next_start: Number.isFinite(nextStart) ? new Date(nextStart).toISOString() : null, final });
    } else put("f1", "Formula One", "in_season", { season: N?.season || ST?.season });
  }

  // La Liga: a table where every side has played every game is a finished season; a table at nought with the first
  // league fixture near is the build-up
  const T = val(data, "laliga_table")?.rows || [], club = F.football_club?.name, FB = val(data, "football");
  if (T.length) {
    // (a part of a table cannot say a season is over: a full league has ten sides or more)
    const games = 2 * (T.length - 1), me = T.find(r => r.team === club), all = T.length >= 10 && T.every(r => (r.played ?? 0) >= games), none = T.every(r => !(r.played > 0));
    const lgNext = (FB?.next || []).filter(m => /la liga/i.test(m.competition || "")).map(m => ms(m.date)).sort((a, b) => a - b)[0];
    const lgLast = [FB?.last, ...(val(data, "madrid_hub")?.results || [])].filter(m => m && /la liga/i.test(m.competition || "")).map(m => ms(m.date)).sort((a, b) => b - a)[0];
    const final = me ? `${club} finished ${ord(me.rank)} on ${me.points} points${T[0] && T[0] !== me ? `; ${T[0].team} champions` : ""}` : null;
    if (all) put("laliga", "La Liga", afterEnd(lgLast, lgNext, now, W, B), { final });
    else if (none) put("laliga", "La Liga", Number.isFinite(lgNext) && lgNext - now <= B * D ? "build_up" : "off");
    else put("laliga", "La Liga", "in_season");
  }

  // Cups (the Champions League, the Copa del Rey...): Madrid's own ties (club_knockouts). Lost a tie: out; won the
  // final: wrap; else in season while Madrid have a fixture in it or played in it in the last 45 days
  const KO = val(data, "club_knockouts")?.rounds || [], fx = [...(FB?.next || []), ...(val(data, "madrid_hub")?.fixtures || [])];
  const cups = new Set([...KO.map(r => r.cup), ...fx.map(m => m.competition).filter(c => c && !/la liga|friendly/i.test(c))]);
  for (const cup of cups) {
    const mine = KO.filter(r => r.cup === cup).flatMap(r => r.ties.filter(t => t.ours).map(t => ({ ...t, round: r.round, to: r.to })));
    const last = mine.sort((a, b) => ms(b.to) - ms(a.to))[0];
    const lostBy = last && last.state === "done" && last.through && last.through !== club ? last.through : null;
    const end = last ? ms(last.legs?.[last.legs.length - 1]?.date || last.to) : NaN;
    const key = cup.toLowerCase().replace(/[^a-z]+/g, "_");
    if (lostBy) put(key, cup, now - end <= W * D ? "out" : "off", { out: true, line: `${club} out of the ${cup} in the ${String(last.round).toLowerCase()}, to ${lostBy}` });
    else if (last && /^final$/i.test(last.round) && last.state === "done" && last.through === club) put(key, cup, now - end <= W * D ? "wrap" : "off", { final: `${club} won the ${cup}` });
    else if (fx.some(m => m.competition === cup && ms(m.date) > now) || mine.some(t => ms(t.to) > now - 45 * D)) put(key, cup, "in_season");
  }

  // The NBA: ESPN's regular season flag; a last game inside wrap_days after it is the wrap
  const NB = val(data, "nba");
  if (NB) {
    // a preseason game is not the end of a season (October 2026: the preseason read as a wrap)
    const lastG = NB.last?.preseason ? NaN : ms(NB.last?.date), nextG = (NB.next || []).filter(g => !g.preseason).map(g => ms(g.date)).sort((a, b) => a - b)[0];
    put("nba", "NBA", NB.in_season ? "in_season" : afterEnd(lastG, nextG, now, W, B));
  }

  // Leagues on a calendar only (the IPL, from Cricbuzz's league schedule: cricket_leagues)
  for (const lg of val(data, "cricket_leagues")?.leagues || []) {
    const a = ms(lg.start), z = ms(lg.end) + D - 1, team = (F.cricket_leagues || []).find(x => x.league === lg.league)?.team || null;
    const stage = now < a ? (a - now <= B * D ? "build_up" : "off") : now <= z ? "in_season" : now - z <= W * D ? "wrap" : "off";
    put(lg.key, `${lg.league} ${lg.season}`, stage, { start: lg.start, end: lg.end, team });
  }
  return out;
}

export const stageOf = (list, key) => (list || []).find(s => s.key === key)?.stage || null;
export const talksTable = st => !st || st === "in_season"; // a table in the present tense only in season

// A sentence that talks of a finished competition as if it were still on ("Max Verstappen sits second in the drivers'
// championship", 29 Dec 2026, three weeks after the season): the podcast's checker and the paper's validator refuse it.
// Past tense ("finished second") passes.
const TERMS = { f1: /\b(drivers['’]? (championship|standings|title)|constructors['’]? (championship|standings)|world championship|formula one standings)\b/i, laliga: /\bla liga\b|\b(the|league) table\b/i, nba: /\b(nba standings|western conference|in the west)\b/i };
const NOW = /\b(sits?|lies|lie|leads?|leading|trails?|trailing|is (top|bottom|\w+(st|nd|rd|th)))\b|\b(points?|clear) (behind|ahead|clear)\b|\bbehind (the )?leaders?\b|\btitle race\b/i;
export function staleTalk(text, list) {
  const out = [], sens = String(text || "").split(/(?<=[.!?])\s+/);
  for (const x of list || []) {
    if (x.stage === "in_season" || x.stage === "build_up") continue;
    const T = TERMS[x.key] || new RegExp(`\\b${x.label.replace(/[^a-z ]/gi, "").trim()}\\b`, "i");
    for (const sen of sens) if (T.test(sen) && NOW.test(sen)) out.push({ key: x.key, label: x.label, stage: x.stage, sentence: sen });
  }
  return out;
}
export const stageWords = st => (st === "off" ? "in its off-season" : st === "out" ? "over for us" : "finished");

// One line each for the editor's brief (scripts/prep.mjs) and the podcast writer
const SAY = { build_up: "build-up: the start and squads, never last season's table", in_season: "in season", out: "knocked out: one past-tense line, then nothing on it", wrap: "just finished: past tense only", off: "off-season: no standings, real news only" };
export const seasonLines = list => (list || []).map(s => `${s.label}: ${SAY[s.stage] || s.stage}${s.final && (s.stage === "wrap" || s.stage === "off") ? ` (${s.final})` : ""}${s.line ? ` (${s.line})` : ""}${s.start && s.stage !== "in_season" ? ` (from ${s.start.slice(0, 10)})` : ""}`);

// /api/live/cricket_leagues: each league in config follows.cricket_leagues with its dates, from Cricbuzz's league
// schedule ("Indian Premier League 2027 Matches 27 Mar 2027 - 30 May 2027")
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const day = s => { const m = String(s).match(/(\d{1,2}) (\w{3}) (\d{4})/); return m && MON[m[2].toLowerCase()] != null ? new Date(Date.UTC(+m[3], MON[m[2].toLowerCase()], +m[1])).toISOString().slice(0, 10) : null; };
export function parseLeagues(html, wanted, now = Date.now()) {
  const out = [];
  for (const w of wanted) {
    const re = new RegExp(`${w.league.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d{4}) Matches\\s*(\\d{1,2} \\w{3} \\d{4})\\s*-\\s*(\\d{1,2} \\w{3} \\d{4})`, "g");
    const all = [...String(html).matchAll(re)].map(m => ({ season: m[1], start: day(m[2]), end: day(m[3]) })).filter(x => x.start && x.end);
    // the one under way, else the next to start, else the last to finish
    const pick = all.find(x => Date.parse(x.start) <= now && now <= Date.parse(x.end) + D) || all.filter(x => Date.parse(x.start) > now).sort((a, b) => a.start < b.start ? -1 : 1)[0] || all.sort((a, b) => a.end < b.end ? 1 : -1)[0];
    if (pick) out.push({ key: w.key, league: w.league, ...pick });
  }
  return out;
}
export async function cricket_leagues() {
  const { getText, config } = await import("./live.js"), wanted = config().follows?.cricket_leagues || [];
  try {
    const html = await getText("https://www.cricbuzz.com/cricket-schedule/series/league", { timeout: 12000, headers: { "user-agent": "Mozilla/5.0" } });
    const leagues = parseLeagues(html, wanted);
    if (wanted.length && !leagues.length) throw new Error("no followed league in Cricbuzz's league schedule");
    return { ok: true, value: { leagues }, source: "Cricbuzz", as_of: new Date().toISOString(), stale: false };
  } catch (e) { return { ok: false, value: null, source: null, as_of: null, stale: false, error: String(e?.message || e) }; }
}
export const SEASON = { cricket_leagues };
export const SEASON_CACHE = { cricket_leagues: [21600, 86400] };
