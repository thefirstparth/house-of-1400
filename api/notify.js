import { stateClaim, stateConfigured, stateGet, stateRelease, stateSet } from "../lib/state.js";
import { readLatest } from "../lib/edition-file.js";
import { config } from "../lib/live.js";

// Telegram for The House of 1400. No key needed: it can only ever send the deployed edition's own summary, at most
// once per edition (a marker in Blob), so calling it twice or from anywhere does nothing more.
//   POST /api/notify?run=main|retry1|retry2|retry3   the daily run, after the edition is live, and the notify Action
//        (.github/workflows/notify.yml) as soon as the pushed edition is deployed (26 Nov 2026: on 17, 18, 21 and 23 Nov
//        the run published but never called this, and the summary waited for the 16:00 cron)
//   POST /api/notify?podcast=YYYY-MM-DD&k=<folder>     the podcast job (scripts/podcast/make.mjs), once the day's episode
//        is in the feed: a separate message, at most once a day, with the writer and voice that made it (Parth, 13 Oct)
//   GET  /api/notify                                   the Vercel crons at 15:00 and 16:00 IST: send the summary if
//        nothing else did; at 16:00 only, one "no paper today" message if today's edition never went live.
// Setup: TELEGRAM_BOT_TOKEN in Vercel, then send any message to the bot once. TELEGRAM_CHAT_ID is optional: without
// it the chat is found from the bot's recent messages and remembered.
const TZ = "Asia/Kolkata";
const LIVE_KEYS = ["weather", "f1_next", "f1_standings", "f1_last", "football", "laliga_table", "nba", "tennis", "markets", "fx", "crypto", "gold_in", "trends", "betting", "movers"];
const RUNS = { main: "the 14:00 run", retry1: "the 14:29 retry", retry2: "the 14:58 retry", retry3: "the 15:27 retry" };
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const yesterday = () => new Date(Date.now() - 864e5).toLocaleDateString("en-CA", { timeZone: TZ });
const hm = () => new Date().toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const longDate = ymd => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(/\bSept\b/, "Sep");
const KEY_NAMES = { weather: "weather", f1_next: "F1 schedule", f1_standings: "F1 standings", f1_last: "F1 results", football: "Madrid fixtures", laliga_table: "La Liga table", nba: "NBA", tennis: "tennis", markets: "markets", fx: "rupee", crypto: "Bitcoin", gold_in: "gold", trends: "trends", betting: "betting prices", movers: "market movers" };

// The markers (sent today, podcast sent, the chat) are in Redis since 31 Oct 2026 (lib/state.js): no list and no
// Blob read each time; a day's marker lasts a week, the chat for good. Blob as before when there is no store.
async function marker(name) {
  if (!stateConfigured()) return null;
  return stateGet(`notify-${name}`, `notify/${name}.json`);
}
const mark = (name, obj) => (stateConfigured() ? stateSet(`notify-${name}`, `notify/${name}.json`, obj, name === "chat" ? 0 : 7) : null);

async function chatId(token) {
  if (process.env.TELEGRAM_CHAT_ID) return process.env.TELEGRAM_CHAT_ID;
  const saved = await marker("chat").catch(() => null);
  if (saved?.id) return saved.id;
  const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates`);
  const j = await r.json().catch(() => ({}));
  const chats = (j.result || []).map(u => (u.message || u.edited_message || u.my_chat_member)?.chat).filter(c => c?.type === "private");
  const id = chats.at(-1)?.id;
  if (id) await mark("chat", { id }).catch(() => {});
  return id || null;
}

export async function send(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { sent: false, reason: "TELEGRAM_BOT_TOKEN is not set in Vercel" };
  const chat = await chatId(token);
  if (!chat) {
    // Say which bot this token belongs to and what it can see, so the setup can be checked from here.
    const me = await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json().catch(() => ({}));
    const up = await (await fetch(`https://api.telegram.org/bot${token}/getUpdates`)).json().catch(() => ({}));
    const seen = up.ok ? `${(up.result || []).length} recent update(s)` : `getUpdates error: ${up.description || "unknown"}`;
    return { sent: false, reason: `no chat yet for @${me.result?.username || "?"} (${seen}): open that bot in Telegram, press Start or send any message, then try again` };
  }
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  return r.ok ? { sent: true } : { sent: false, reason: `telegram ${r.status}` };
}

// The message (Parth, 12 Oct 2026: short, structured, the right data; 26 Nov: easier to read, see summary). A warning
// line only when something went wrong. Every figure comes from the edition's own snapshot; a missing one is left out, never guessed.
const num = (n, d = 0) => Number(n).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = x => `${x >= 0 ? "▲" : "▼"}${Math.abs(x).toFixed(1)}%`;
const ymdIST = t => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const whenIST = (utc, now) => {
  const d = new Date(utc), days = (Date.parse(ymdIST(d)) - Date.parse(ymdIST(now))) / 864e5;
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
  return `${day} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ })}`;
};
const surname = n => String(n || "").trim().split(/\s+/).at(-1);
const SOON = 3 * 864e5; // fixtures within the next three days

function upNext(E, cfg, now) {
  const out = [], soon = u => { const t = Date.parse(u); return t > now - 2 * 36e5 && t < now + SOON; };
  const club = cfg.follows?.football_club?.name || "", clubShort = surname(club);
  const team = { madrid: ["⚽", clubShort || "Madrid"], india_cricket: ["🏏", "India"] };
  for (const [key, c] of Object.entries(E.chronology || {})) {
    const n = c?.next; if (!n?.when_utc || !soon(n.when_utc)) continue;
    if (/f1|max/.test(key)) out.push([n.when_utc, `🏎️ ${n.label}, ${whenIST(n.when_utc, now)}`]);
    else if (team[key]) out.push([n.when_utc, `${team[key][0]} ${team[key][1]} v ${n.label}, ${whenIST(n.when_utc, now)}`]);
    else if (/nba|warriors/.test(key)) out.push([n.when_utc, `🏀 Warriors v ${n.label}, ${whenIST(n.when_utc, now)}`]);
  }
  for (const p of E.tennis?.players || []) {
    const m = p.next_match; if (!m?.when_utc || !soon(m.when_utc)) continue;
    const opp = (m.text || "").match(/\bv\.? ([A-Z][\p{L}'.-]+(?: [A-Z][\p{L}'.-]+)*)/u)?.[1];
    out.push([m.when_utc, `🎾 ${surname(p.name)}${opp ? ` v ${surname(opp)}` : ""}, ${whenIST(m.when_utc, now)}`]);
  }
  return out.sort((a, b) => Date.parse(a[0]) - Date.parse(b[0])).map(x => x[1]);
}

// one line: Nifty, the rupee, gold (Sensex and Bitcoin stay in the paper)
function moneyLine(E) {
  const s = E.snapshot || {}, ok = k => s[k]?.value && !s[k]?.error ? s[k].value : null;
  const nifty = ok("markets")?.indices?.find(x => x.name === "Nifty 50"), fx = ok("fx"), gold = ok("gold_in"), parts = [];
  if (nifty && Number.isFinite(nifty.price) && Number.isFinite(nifty.change_pct)) parts.push(`Nifty ${num(nifty.price)} ${pct(nifty.change_pct)}${nifty.session_date && nifty.session_date !== E.date ? ` (${longDate(nifty.session_date).split(" ")[0]})` : ""}`);
  if (Number.isFinite(fx?.price)) parts.push(`₹${fx.price.toFixed(2)}/$`);
  if (Number.isFinite(gold?.per_10g_24k)) parts.push(`Gold ₹${num(gold.per_10g_24k)}`);
  return parts.join(" · ");
}

// Headlines: the paper's own stories and briefs (front page first, then the sections), most important first by
// Bhide's art scores, 4 to 10 of them. "The day in a minute" belongs to the page and is not used here.
function headlines(E) {
  const items = [];
  if (E.front) items.push(E.front.lead, ...(E.front.seconds || []), ...(E.front.briefs || []));
  for (const S of Object.values(E.sections || {})) items.push(...(S.stories || []), ...(S.briefs || []));
  const seen = new Set(), list = items.filter(i => i?.headline && !seen.has(i.id) && seen.add(i.id));
  const imp = Object.fromEntries((E.art_scores || []).map(x => [x.story_id, x.importance ?? 0]));
  const [lead, ...rest] = list;
  const ranked = rest.map((x, i) => ({ x, i })).sort((a, b) => (imp[b.x.id] ?? 1) - (imp[a.x.id] ?? 1) || a.i - b.i).map(r => r.x);
  const strong = ranked.filter(x => (imp[x.id] ?? 1) >= 2);
  return [lead, ...ranked.slice(0, Math.min(9, Math.max(3, strong.length)))].filter(Boolean);
}

// 26 Nov 2026 (Parth: "too cluttered or too clamped up to read"; then, of the spaced version with signs, "I like this
// style. Let's keep the top 7 headlines"): the paper's own short lines ("the day in a minute"), at most seven, one per
// line with a blank line between, the lead in bold, every other line with its desk's sign. Then one money line, every
// match in the next three days, and the link. Full headlines only if an edition has no short lines.
const SIGN = { India: "🇮🇳", World: "🌍", Money: "💰", AI: "🤖", Tech: "💻", Sport: "🏅", Bengaluru: "🏙️", "Close to Home": "🏙️", Science: "🔬", Culture: "🎬", "Off Duty": "🎬" };
const TOP = 7;
function shortLines(E) {
  const g = (E.glance || []).filter(x => x?.line);
  if (g.length) return g.slice(0, TOP).map(x => ({ text: x.line, sign: SIGN[x.section] || "•" }));
  return headlines(E).slice(0, TOP).map(x => ({ text: x.headline, sign: SIGN[String(x.kicker || "").split("·")[0].trim()] || "•" }));
}
export function summary(E, origin, run, { cfg = {}, now = Date.now() } = {}) {
  const lines = [`📰 <b>The House of 1400</b> · ${esc(longDate(E.date))}`];
  const items = shortLines(E);
  if (items.length) {
    const [lead, ...rest] = items;
    lines.push("", `<b>${esc(lead.text)}</b>`);
    for (const i of rest) lines.push("", `${i.sign} ${esc(i.text)}`);
  } else lines.push("", "<b>Today's paper is out</b>");
  const mo = moneyLine(E);
  const next = upNext(E, cfg, now);
  if (mo || next.length) lines.push("", "—");
  if (mo) lines.push(`📈 ${esc(mo)}`);
  for (const n of next) lines.push(esc(n));
  lines.push("", `<a href="${origin}/">Read the paper →</a>`);
  // Only when something went wrong: a retry published, or live data is older than it should be.
  const snap = E.snapshot || {};
  const down = LIVE_KEYS.filter(k => !snap[k]?.value || snap[k]?.error);
  const warn = [];
  if (run && run !== "main" && RUNS[run]) warn.push(`published by ${RUNS[run]}`);
  if (down.length) warn.push(`older data for ${down.map(k => KEY_NAMES[k] || k).join(", ")}`);
  if (warn.length) lines.push("", `⚠️ <i>${esc(warn.join(" · "))}</i>`);
  return lines.join("\n");
}

// The podcast's message: the episode's own record (written by make.mjs next to the MP3, in the private store), so it can
// only ever announce an episode that is really in the feed, and only today's, once.
const MODEL_NAMES = m => String(m || "").replace(/^gemini-/, "Gemini ").replace(/-flash-lite/, " Flash Lite").replace(/-flash-tts/, " Flash TTS").replace(/-flash/, " Flash").replace(/-preview/, " (preview)").replace(/-tts/, " TTS").replace(/^Gemini (\d+)-([a-z])([a-z]+)$/, (_, n, a, b) => `Gemini ${n} ${a.toUpperCase()}${b}`);
async function podcast(url) {
  const d = url.searchParams.get("podcast") || "", dry = url.searchParams.has("dry");
  // the folder: from the job, or the one the feed lives in (api/podcast.js remembers it in Redis)
  const k = url.searchParams.get("k") || (await stateGet("podcast-folder", null).catch(() => null))?.k || "";
  if (url.searchParams.has("kept")) return keptPlain(k, d);
  if (!/^[a-f0-9]{24}$/.test(k) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return Response.json({ ok: false, sent: false, reason: "bad request" }, { status: 400 });
  // (27 Nov 2026) a retry after midnight still announces the day's better take, until noon
  const lateOk = d === yesterday() && hm() < "12:00";
  if (!dry && d !== today() && !lateOk) return Response.json({ ok: true, sent: false, reason: "only today's episode is announced" });
  // once a day, except that a better take is announced too: a Gemini-written one over a plain-script episode (26 Nov
  // 2026), or the main writer's evening take over a backup writer's (29 Dec 2026, Parth: "send a Telegram when it
  // replaces"); never twice for the same take
  const before = dry ? null : await marker(`podcast-${d}`);
  if (before && before.by !== "code" && !url.searchParams.has("better")) return Response.json({ ok: true, sent: false, reason: "already sent today" });
  let m = null;
  try { const { get } = await import("@vercel/blob"); const r = await get(`podcast/${k}/${d}.json`, { access: "private", useCache: false }); m = r?.stream ? await new Response(r.stream).json() : null; } catch {}
  if (!m) return Response.json({ ok: true, sent: false, reason: "no episode in the feed for that day" });
  if (before && (m.by === "code" || (m.v || 1) <= (before.v || 1) || m.by === before.by)) return Response.json({ ok: true, sent: false, reason: "already sent today" });
  const backupW = /lite/.test(m.by) || m.by === "code", backupV = m.voice === "kokoro" || (m.voice_model && !/3\.8-flash-tts/.test(m.voice_model));
  const writer = m.by === "code" ? "the plain script made by code (every Gemini writer failed)" : `${MODEL_NAMES(m.by)}${backupW ? " (backup writer)" : ""}`;
  const voice = m.voice === "kokoro" ? "Kokoro (backup voice, no Gemini)" : `${MODEL_NAMES(m.voice_model || "gemini-3.8-flash-tts")}${backupV ? " (backup voice)" : ""}`;
  const mins = Number.isFinite(m.seconds) ? `${Math.floor(m.seconds / 60)} min ${String(Math.round(m.seconds % 60)).padStart(2, "0")} s` : null;
  const text = [before?.by === "code" ? `🎧 <b>A better take of today's podcast is in Apple Podcasts</b> (${esc(longDate(d))}), written by Gemini this time`
    : before ? `🎧 <b>A better take of today's podcast is in Apple Podcasts</b> (${esc(longDate(d))}), rewritten by ${esc(MODEL_NAMES(m.by))} with fewer slips than ${esc(MODEL_NAMES(before.by))}'s` : `🎧 <b>Today's podcast is in Apple Podcasts</b> (${esc(longDate(d))})`, `<i>${esc(String(m.title || "").replace(/^[^·]*·\s*/, ""))}</i>`, "",
    [mins, `script: ${esc(writer)}`, `voice: ${esc(voice)}`].filter(Boolean).join("\n"), "", `<a href="${esc(m.url)}">Listen here →</a>`].join("\n");
  if (dry) return Response.json({ ok: true, sent: false, text });
  const out = await send(text);
  if (out.sent) await mark(`podcast-${d}`, { at: new Date().toISOString(), by: m.by, v: m.v || 1, voice: m.voice_model || m.voice });
  return Response.json({ ok: true, ...out });
}

// Today's episode went out on the code's plain script and a retry found Gemini still busy (26 Nov 2026, Parth: "If it
// doesn't, can you give me an update on Telegram?"). Only for an episode the code wrote, at most three a day.
async function keptPlain(k, d) {
  if (!/^[a-f0-9]{24}$/.test(k) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return Response.json({ ok: false, sent: false, reason: "bad request" }, { status: 400 });
  if (d !== today() && !(d === yesterday() && hm() < "12:00")) return Response.json({ ok: true, sent: false, reason: "only today's episode" });
  let m = null;
  try { const { get } = await import("@vercel/blob"); const r = await get(`podcast/${k}/${d}.json`, { access: "private", useCache: false }); m = r?.stream ? await new Response(r.stream).json() : null; } catch {}
  if (m?.by !== "code") return Response.json({ ok: true, sent: false, reason: "today's episode was not written by code" });
  const seen = (await marker(`podcast-kept-${d}`))?.n || 0;
  if (seen >= 3) return Response.json({ ok: true, sent: false, reason: "already sent three today" });
  const t = hm(), next = t < "18:30" ? "The next tries are around 19:00 and 22:00 IST; if one works, a better take replaces it and you get a message." : t < "21:30" ? "One more try around 22:00 IST; if it works, a better take replaces it and you get a message." : "That was the last try today, so today's episode stays as it is.";
  const out = await send([`🎧 <b>Today's podcast: Gemini was still too busy</b> (${esc(longDate(d))})`, "", `A retry could not get a script from Gemini, so the episode in Apple Podcasts is still the plain one written by code.`, next].join("\n"));
  if (out.sent) await mark(`podcast-kept-${d}`, { n: seen + 1, at: new Date().toISOString() });
  return Response.json({ ok: true, ...out });
}

async function handle(request, { cron }) {
  const url = new URL(request.url);
  if (!cron && url.searchParams.has("podcast")) return podcast(url);
  const origin = (process.env.SITE_URL || url.origin).replace(/\/+$/, "");
  const run = url.searchParams.get("run");
  const E = readLatest();
  const day = today();
  if (E?.date === day) {
    if (await marker(`sent-${day}`)) return Response.json({ ok: true, sent: false, reason: "already sent today" });
    if (!(await stateClaim(`notify-sent-${day}`))) return Response.json({ ok: true, sent: false, reason: "already being sent" });
    const out = await send(summary(E, origin, cron ? null : run, { cfg: config() }));
    if (out.sent) await mark(`sent-${day}`, { at: new Date().toISOString(), run: run || (cron ? "cron" : null) });
    else await stateRelease(`notify-sent-${day}`);
    return Response.json({ ok: true, ...out });
  }
  // Today's edition is not live. Only the afternoon cron says so, once, after the last retry has had its chance.
  if (!cron || hm() < "15:55") return Response.json({ ok: true, sent: false, reason: "today's edition is not live yet" });
  if (await marker(`late-${day}`)) return Response.json({ ok: true, sent: false, reason: "already sent today" });
  const out = await send(`🕯️ <b>No paper today</b> (${esc(longDate(day))}).\nNone of the runs published today. The site is showing ${E ? `the edition of ${esc(longDate(E.date))}` : "the last edition"}; nothing needs doing on your side.\n\n${origin}/`);
  if (out.sent) await mark(`late-${day}`, { at: new Date().toISOString() });
  return Response.json({ ok: true, ...out });
}

export const POST = request => handle(request, { cron: false });
export const GET = request => handle(request, { cron: true });
