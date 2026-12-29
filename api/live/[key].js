import { CACHE as PAPER_CACHE, LIVE as PAPER } from "../../lib/live.js";
import { TRIAL, TRIAL_CACHE } from "../../lib/trial.js";
import { MONEY, MONEY_CACHE } from "../../lib/money.js";
import { CREASE, CREASE_CACHE } from "../../lib/crease-live.js";
import { FOOTBALL, FOOTBALL_CACHE } from "../../lib/football.js";
import { ODDS, ODDS_CACHE } from "../../lib/odds.js";
import { RAIN, RAIN_CACHE, rainTtl } from "../../lib/rain.js";
import { IMD, IMD_CACHE } from "../../lib/imd.js";
import { OPENAQ, OPENAQ_CACHE } from "../../lib/openaq.js";
import { OFFDUTY, OFFDUTY_CACHE } from "../../lib/offduty.js";
import { SPORTAPP, SPORTAPP_CACHE } from "../../lib/sportapp.js";
import { POOL, POOL_CACHE } from "../../lib/pool.js";
import { TV, TV_CACHE } from "../../lib/tv.js";
import { WXAPP, WXAPP_CACHE } from "../../lib/wxapp.js";
// the new look on trial (/?trial, 27 Nov 2026): its own feeds
import { LOOK_MONEY, LOOK_MONEY_CACHE } from "../../lib/look-money.js";
import { LOOK_BETS, LOOK_BETS_CACHE } from "../../lib/look-bets.js";
import { LOOK_SKY, LOOK_SKY_CACHE } from "../../lib/look-sky.js";
import { LOOK_SPORT, LOOK_SPORT_CACHE } from "../../lib/look-sport.js";
import { SEASON, SEASON_CACHE } from "../../lib/season.js";

// The paper's keys, The Ledger's extra blocks (lib/money.js), Madridismo's competitions (lib/football.js), the odds on every followed match (lib/odds.js), Bengaluru's rain gauges (lib/rain.js), the TV launcher's lines (lib/tv.js), the weather app's feed (lib/wxapp.js) and the trial's keys (lib/trial.js).
const LIVE = { ...PAPER, ...MONEY, ...CREASE, ...FOOTBALL, ...ODDS, ...RAIN, ...IMD, ...OPENAQ, ...OFFDUTY, ...SPORTAPP, ...POOL, ...TV, ...WXAPP, ...TRIAL, ...LOOK_MONEY, ...LOOK_BETS, ...LOOK_SKY, ...LOOK_SPORT, ...SEASON }, CACHE = { ...PAPER_CACHE, ...MONEY_CACHE, ...CREASE_CACHE, ...FOOTBALL_CACHE, ...ODDS_CACHE, ...RAIN_CACHE, ...IMD_CACHE, ...OPENAQ_CACHE, ...OFFDUTY_CACHE, ...SPORTAPP_CACHE, ...POOL_CACHE, ...TV_CACHE, ...WXAPP_CACHE, ...TRIAL_CACHE, ...LOOK_MONEY_CACHE, ...LOOK_BETS_CACHE, ...LOOK_SKY_CACHE, ...LOOK_SPORT_CACHE, ...SEASON_CACHE };

// GET /api/live/<key>. Returns {ok, value, source, as_of, stale}.
export async function GET(request) {
  const url = new URL(request.url);
  const key = url.pathname.split("/").filter(Boolean).pop();
  const fn = Object.hasOwn(LIVE, key) ? LIVE[key] : null;
  if (!fn) return Response.json({ ok: false, error: "unknown key", keys: Object.keys(LIVE) }, { status: 404 });
  let out;
  try { out = await fn(url.searchParams); }
  catch (e) { out = { ok: false, value: null, source: null, as_of: null, stale: false, error: String(e?.message || e) }; }
  let [s, swr] = CACHE[key] || [300, 900];
  // No index trading anywhere: the market feed changes slowly (the rupee, oil, Bitcoin), so hold it for 30 minutes.
  if (key === "markets" && out.ok && !(out.value?.indices || []).some(i => i.live)) [s, swr] = [1800, 3600];
  // the trial's match centre (/match, 27 Nov 2026): a match in play is held for a minute
  if (key === "look_match" && out.ok && out.value?.status?.state === "in") [s, swr] = [60, 60];
  // A match in play: The Crease's score is held for a minute, not ten (Parth, 1 Oct: "Live now" showed a stale score).
  // ...and from 15 minutes before a start until the match is live or over, so the first ball is not ten minutes late
  if (key === "crease" && out.ok && [out.value?.today, out.value?.next, ...(out.value?.main?.formats || []).flatMap(f => f.matches)].some(m => m && (m.state === "live" || (m.state !== "done" && m.state !== "off" && Date.parse(m.start) - Date.now() < 15 * 6e4 && Date.now() - Date.parse(m.start) < 10 * 36e5)))) [s, swr] = [60, 60];
  // A national side's match from 15 minutes before kick-off until full time: held for a minute (the app takes the live
  // state only from this feed's own "in", never from the clock)
  if (key === "intl_hub" && out.ok) {
    const ms = (out.value?.teams || []).flatMap(T => T.next || []).filter(m => !m.completed && m.state !== "post"), now = Date.now();
    if (ms.some(m => Date.parse(m.date) - now < 15 * 6e4 && now - Date.parse(m.date) < 3 * 36e5)) [s, swr] = [60, 60];
    // otherwise held no later than 15 minutes before the next kick-off, so the minute-by-minute window starts on time
    else { const w = ms.map(m => (Date.parse(m.date) - 15 * 6e4 - now) / 1000).filter(x => x > 0).sort((a, b) => a - b)[0]; if (w < s) [s, swr] = [Math.max(60, Math.round(w)), 60]; }
  }
  // Madrid or the Warriors playing: the score held for a minute (Parth, 3 Oct: "the match is live and the score"); a
  // game about to start: held only until its start, so the first live score is not an hour late.
  // The Sport app's Madrid hub: held for a minute while a match is on, so goals and cards arrive with the score
  if (key === "madrid_hub" && out.ok && out.value?.live?.state === "in") [s, swr] = [60, 60];
  // An F1 session on, or due inside 15 minutes (or late to start): ESPN's state held for a minute, not ten
  if (key === "f1_sessions" && out.ok && (out.value?.status || []).some(x => x.state === "in" || (x.state === "pre" && Date.parse(x.start) - Date.now() < 15 * 6e4))) [s, swr] = [60, 60];
  if ((key === "football" || key === "nba") && out.ok) {
    const games = out.value?.next || [], now = Date.now();
    if (games.some(g => g.state === "in" || g.live || (g.state === "pre" && Date.parse(g.date) < now && now - Date.parse(g.date) < 3 * 36e5))) [s, swr] = [60, 60];
    else { const t = games.map(g => (Date.parse(g.date) - now) / 1000).filter(x => x > 0).sort((a, b) => a - b)[0]; if (t < s) [s, swr] = [Math.max(60, Math.round(t)), 60]; }
  }
  // The TV's lines: held a minute while anything is live or starts (or was due to start) within 15 minutes
  if (key === "tv" && out.ok && (out.value?.sport || []).some(x => x.state === "live" || (x.state === "next" && Date.parse(x.start) - Date.now() < 15 * 6e4))) [s, swr] = [60, 60];
  // The ATP list without ESPN's photos and ids (ESPN did not answer): held 10 minutes, not an hour, so photos come back
  if (key === "tennis_hub" && out.ok && out.value?.espn === false) [s, swr] = [600, 600];
  // Weather Union's gauges are read once a slot (every 30 minutes by day, 2 hours at night): held until the next slot
  if (key === "rain" && out.ok) { [s, swr] = [out.hold_s || rainTtl(), 60]; delete out.hold_s; }
  const personal = url.searchParams.has("lat") || (key === "wx" && url.searchParams.has("check"));
  const headers = { "cache-control": out.ok && !personal ? `public, s-maxage=${s}, stale-while-revalidate=${swr}` : "no-store" };
  // The weather app (its own site, the weather repo) reads wx from the phone; the feed holds no coordinates or keys
  if (key === "wx") headers["access-control-allow-origin"] = "*";
  return Response.json(out, { headers });
}
