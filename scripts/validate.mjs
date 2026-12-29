// Validate an edition before it is published. Exit 1 on any error.
// Usage: node scripts/validate.mjs [content/editions/YYYY-MM-DD.json]
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { matchItem } from "../lib/trial.js";
import { MAX_ORDERS } from "../lib/art.js";
import { sameTitle as sameFilm } from "../lib/offduty.js";

export const BANNED_WORDS = ["pivotal", "crucial", "landmark", "testament", "underscores", "underscore", "highlights", "showcases", "delve", "delves", "landscape", "navigate", "navigates", "robust", "seamless", "seamlessly", "notably", "quietly", "amid", "amidst"];
const BANNED_PATTERNS = [
  [/—/, "em dash"],
  [/\bexperts (say|believe|warn)\b/i, "vague attribution"],
  [/\b(it'?s|this is|that'?s) not (just|only|merely)\b/i, "not-just reframe"],
  [/\bnot (just|only|merely) [^.;]{1,60}, but\b/i, "not-X-but-Y reframe"],
  [/, (highlighting|underscoring|signall?ing|reflecting|showcasing|cementing|emphasi[sz]ing|marking a|paving the way)\b/i, "-ing tail"],
  [/\b(nothing (cleared|worth|made) |no confirmed \w+ (was|were) found|could not (be )?(confirm|find|verif)|at press time|press time|by press time|we (searched|checked|looked)|our research|the (daily )?run\b|this edition's research|validator|placeholder|lorem ipsum|TODO|TBD\b)/i, "process or absence language"],
  [/\{\{|\}\}|\[(sample|insert|tk)\]/i, "template residue"],
  [/\bas an ai\b/i, "AI tell"],
];
const ALLOW_TBD = /match TBD/;
const SKIP_KEYS = new Set(["url", "id", "ids", "thread_id", "target", "section", "source", "when_utc", "until_utc", "date", "weekday", "cut_ist", "printed_at", "color", "verdict", "kind", "group", "language", "entity", "level", "snapshot", "as_of", "local_tz"]);

const root = fileURLToPath(new URL("..", import.meta.url));
const read = p => JSON.parse(readFileSync(new URL(p, `file://${root}`), "utf8"));

function walkStrings(obj, path, out) {
  if (typeof obj === "string") out.push([path, obj]);
  else if (Array.isArray(obj)) obj.forEach((v, i) => walkStrings(v, `${path}[${i}]`, out));
  else if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj)) if (!SKIP_KEYS.has(k)) walkStrings(v, path ? `${path}.${k}` : k, out);
  return out;
}

const STOP = new Set("a an the of in on at to for and or but with from by as is are was were be after before over under into than this that his her their its it he she they we you i".split(" "));
const toks = s => new Set(String(s).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(w => w && !STOP.has(w)));
const jaccard = (a, b) => { const A = toks(a), B = toks(b); const i = [...A].filter(x => B.has(x)).length; return i / (A.size + B.size - i || 1); };

// The opening words of a headline or line bring too little that was not printed last time (under a third of them new;
// the names in the story always repeat): a retelling, not news. A first sentence names more people and places, so it
// is held only to bring one new word in its first eight (need 1).
const opens = (text, printed, n = 6, need = 0) => { const P = toks(printed), A = [...toks(text)].slice(0, n); return A.length >= 3 && A.filter(w => !P.has(w)).length < (need || Math.ceil(A.length / 3)); };
const prevEdition = date => { try { return read(`content/editions/${date}.json`); } catch { return null; } };

export { afterClose } from "../lib/after-close.js";
import { afterClose } from "../lib/after-close.js";
import { seasonsOf, staleTalk, stageWords } from "../lib/season.js";

export const SEASONS_FROM = "2026-12-30";
export function allItems(E) {
  const items = [];
  if (E.front) {
    items.push({ ...E.front.lead, _where: "front.lead", _kind: "story" });
    E.front.seconds?.forEach((s, i) => items.push({ ...s, _where: `front.seconds[${i}]`, _kind: "story" }));
    E.front.briefs?.forEach((s, i) => items.push({ ...s, _where: `front.briefs[${i}]`, _kind: "brief" }));
  }
  for (const [id, S] of Object.entries(E.sections || {})) {
    S.stories?.forEach((s, i) => items.push({ ...s, _where: `sections.${id}.stories[${i}]`, _kind: "story" }));
    S.briefs?.forEach((s, i) => items.push({ ...s, _where: `sections.${id}.briefs[${i}]`, _kind: "brief" }));
    S.lines?.forEach((s, i) => items.push({ ...s, section: id, sources: [{ label: s.source, url: s.url }], _where: `sections.${id}.lines[${i}]`, _kind: "line" }));
  }
  return items;
}

export function validateEdition(E, { ledger = null, schema = read("content/schema.json") } = {}) {
  const errors = [], warnings = [];
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const v = ajv.compile(schema);
  if (!v(E)) for (const e of v.errors) errors.push(`schema: ${e.instancePath || "/"} ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ""}`);
  if (!E || typeof E !== "object" || !E.date) return { errors, warnings };

  // Art (lib/art.js; Parth, 1 Oct 2026): Bhide scores every printed story (art_scores) and publish.mjs picks the orders.
  // Never an error: nothing about art stops the paper from printing. Warnings say what is missing.
  {
    // From the 5 Oct 2026 edition briefs are scored too and the strongest fill a thin day (Parth, 4 Oct: "go with option 1").
    const withBriefs = E.date >= "2026-10-05";
    const stories = allItems(E).filter(i => i._kind === "story" || (withBriefs && i._kind === "brief")), ids = new Set(stories.map(i => i.id));
    for (const o of E.art_orders || []) if (!ids.has(o.story_id)) warnings.push(`art_orders: ${o.story_id} is not a printed story${withBriefs ? " or brief" : " (briefs get no art)"}`);
    if (E.date > "2026-10-01") {
      const scored = new Set((E.art_scores || []).map(x => x.story_id));
      const unscored = [...new Map(stories.map(st => [st.id, st])).values()].filter(st => !scored.has(st.id) && st.section !== "sky");
      if (!E.art_scores?.length) warnings.push("art_scores: score every printed story (importance, relevance, drawable) so the art orders can be picked (EDITORIAL.md, Art orders)");
      else if (unscored.length) warnings.push(`art_scores: ${unscored.length} printed ${unscored.length > 1 ? `${withBriefs ? "stories and briefs" : "stories"} are` : `${withBriefs ? "item" : "story"} is`} not scored (${unscored.slice(0, 4).map(x => x.id).join(", ")})`);
      for (const x of E.art_scores || []) if (!ids.has(x.story_id)) warnings.push(`art_scores: ${x.story_id} is not a printed story${withBriefs ? " or brief" : ""}`);
    }
  }

  // India at multi-nation events (from 2 Oct 2026, Parth, after the hockey semi-final v Pakistan was missed): while an
  // event in config multi_events runs, checks.india_knockouts lists India's men's (and mixed) knockouts from the quarter-final on, bronze-medal matches included, and women's finals, in every sport (Parth);
  // each one still to come in the next seven days is in The Fixture List (by time, or by opponent and day when the time
  // is not yet confirmed), and each one played is in the paper (covered_by).
  if (E.date > "2026-10-01") {
    let EV = []; try { EV = read("config/house.json").multi_events?.events || []; } catch {}
    const on = EV.filter(ev => E.date >= ev.from && E.date <= ev.until);
    if (on.length) {
      const K = E.checks?.india_knockouts;
      if (!Array.isArray(K)) errors.push(`checks.india_knockouts: ${on.map(e => e.name).join(", ")} is on; list India's men's knockouts (quarter-final on, bronze included) and women's finals in every sport (an empty list only if there are none)`);
      else {
        const printedIds = new Set(allItems(E).map(i => i.id));
        const cut = Date.parse(`${E.date}T${E.cut_ist || "14:00"}:00+05:30`), dayOf = t => new Date(Date.parse(t) + 5.5 * 36e5).toISOString().slice(0, 10);
        for (const k of K) {
          // women's matches count only in a final (Parth, 1 Oct)
          if (k.team === "women" && !/final|gold/i.test(k.round) || k.team === "women" && /semi|quarter/i.test(k.round)) continue;
          const t = k.when_utc ? Date.parse(k.when_utc) : NaN;
          if (k.result) { if (!k.covered_by || !printedIds.has(k.covered_by)) errors.push(`checks.india_knockouts: India's ${k.sport} ${k.round} v ${k.opponent} (${k.result}) needs covered_by, an item in this edition`); continue; }
          if (!Number.isNaN(t) && t - cut > 7 * 864e5) continue;
          if (E.date >= "2026-10-03" && /cricket/i.test(k.sport || "")) continue; // the page builds India's cricket rows from The Crease's feed
          const hit = (E.fixtures || []).some(f => (!Number.isNaN(t) && !k.time_tbc) ? Math.abs(Date.parse(f.when_utc) - t) <= 30 * 6e4 : new RegExp(k.opponent.split(" ")[0], "i").test(f.label) && (!k.when_utc || dayOf(f.when_utc) === dayOf(k.when_utc)));
          if (!hit) errors.push(`fixtures: India's ${k.team ? k.team + "'s " : ""}${k.sport} ${k.round} v ${k.opponent}${k.when_utc ? ` at ${k.when_utc}` : ""} is not in The Fixture List`);
        }
      }
    }
  }

  // The Fixture List carries every Real Madrid match and every F1 qualifying and race in the next seven days, from the
  // edition's own snapshot (from 2 Oct 2026, after India's 3rd ODI went missing on 1 Oct).
  // From the 3 Oct 2026 edition the page builds these rows itself from the live feeds (Parth, 3 Oct): India's cricket,
  // Real Madrid, F1 and the followed tennis players. The edition writes only what no feed covers (india_other), and a
  // row of its own for those is not needed (the page ignores it while the feed answers).
  if (E.date >= "2026-10-03") {
    const dup = (E.fixtures || []).filter(f => ["india_cricket", "madrid", "f1"].includes(f.entity));
    if (dup.length) warnings.push(`fixtures: ${dup.length} row(s) for India's cricket, Real Madrid or F1; the page builds these from the live feeds now, leave them out`);
  }
  if (E.date > "2026-10-01" && E.date < "2026-10-03" && E.snapshot) {
    const cut = Date.parse(`${E.date}T${E.cut_ist || "14:00"}:00+05:30`), week = t => t > cut && t - cut < 7 * 864e5;
    const has = (ent, t) => (E.fixtures || []).some(f => f.entity === ent && Math.abs(Date.parse(f.when_utc) - t) <= 30 * 6e4);
    for (const m of E.snapshot.football?.value?.next || []) { const t = Date.parse(m.date); if (week(t) && !has("madrid", t)) errors.push(`fixtures: Real Madrid ${m.home ? "v" : "at"} ${m.opponent} (${m.competition}) at ${m.date} is in the next seven days but not in The Fixture List`); }
    for (const x of E.snapshot.f1_next?.value?.race?.sessions || []) { const t = Date.parse(x.start); if (/^(qualifying|race|sprint)$/i.test(x.name) && week(t) && !has("f1", t)) errors.push(`fixtures: F1 ${x.name} at ${x.start} is in the next seven days but not in The Fixture List`); }
  }

  // Date and weekday
  const wd = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(E.date + "T12:00:00Z").getUTCDay()];
  // Where to watch tennis: two independent sources for the Indian streamer, and never Tennis TV (Parth, 1 Oct).
  for (const ev of E.tennis?.events || []) {
    if (!ev.where) continue;
    if (/tennis\s*tv/i.test(ev.where)) errors.push(`tennis: ${ev.name} lists Tennis TV; name the Indian streaming partner, or leave "where" out`);
    const hosts = new Set((ev.where_sources || []).map(u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return null; } }).filter(Boolean));
    if (hosts.size < 2) errors.push(`tennis: ${ev.name} says "${ev.where}" with ${hosts.size} source(s); two different sites must name it, or leave "where" out`);
  }
  // The race ahead: prices at press time as published, and every pick linked to an open outlet.
  const pv = E.sections?.paddock?.data?.preview;
  if (pv) {
    if (!pv.text) errors.push("paddock: preview has no text");
    for (const o of pv.market?.outcomes || []) if (!(o.prob >= 0 && o.prob <= 100)) errors.push(`paddock: preview market price for ${o.name} is ${o.prob}`);
    let PH = []; try { PH = read("config/house.json").sources?.paywalled?.hosts || []; } catch {}
    const PAID = u => { try { const h = new URL(u).hostname.replace(/^www\./, ""); return PH.some(p => h === p || h.endsWith("." + p)); } catch { return false; } };
    for (const x of pv.picks || []) if (!/^https:\/\//.test(x.url || "") || PAID(x.url)) errors.push(`paddock: preview pick from ${x.outlet} needs an open outlet's link`);
  }
  // Max Watch opens with the live position, points and gap; the note must not say them again (1 Oct audit).
  const mn = E.sections?.paddock?.data?.max_note;
  if (mn && /\bstandings\b|\bpoints?\b|\bbehind\b|\bchampionship\b/i.test(mn)) errors.push(`paddock: max_note repeats the standings the page already prints live ("${mn.slice(0, 60)}"); say only what the numbers do not`);
  if (E.weekday !== wd) errors.push(`weekday: ${E.weekday} but ${E.date} is ${wd}`);
  const cut = Date.parse(`${E.date}T${E.cut_ist || "14:00"}:00+05:30`);

  const items = allItems(E);
  // From the 13 Oct 2026 edition (config pool.from; Parth, 12 Oct): code builds the day's pool (scripts/pool.mjs) and
  // the edition is held to fixed numbers and depth below. The hand sweeps and the desk check it replaces are not asked.
  let POOLCFG = {}; try { POOLCFG = read("config/house.json").pool || {}; } catch {}
  const POOL = !!POOLCFG.from && E.date >= POOLCFG.from;

  // Sources on every substantive story
  for (const s of items) if (s._kind === "story" && !(s.sources || []).some(x => /^https?:\/\//.test(x.url))) errors.push(`sources: ${s._where} has no source URL`);
  // From 1 Oct 2026 (Parth has no subscription to them): nothing printed may rest only on paywalled outlets (config
  // sources.paywalled). Find the story at an open outlet and link that; the wire check lists open outlets for each lead.
  if (E.date >= "2026-10-01") {
    let PW = []; try { PW = read("config/house.json").sources?.paywalled?.hosts || []; } catch {}
    const paid = u => { try { const h = new URL(u).hostname.replace(/^www\./, ""); return PW.some(p => h === p || h.endsWith("." + p)); } catch { return false; } };
    for (const s of items) {
      const urls = (s.sources || []).map(x => x.url).filter(u => /^https?:\/\//.test(u || ""));
      if (urls.length && urls.every(paid)) errors.push(`sources: ${s._where} links only paywalled outlets (${[...new Set(urls.map(u => new URL(u).hostname.replace(/^www\./, "")))].join(", ")}); link an open outlet that reports it (ledger/wire-check.json lists them under leads)`);
    }
  }

  // Unique ids and one editorial home per thread (trends and betting included)
  const seenId = new Map(), seenThread = new Map();
  for (const s of items) {
    if (seenId.has(s.id)) errors.push(`dedup: id ${s.id} used at ${seenId.get(s.id)} and ${s._where}`); else seenId.set(s.id, s._where);
    if (seenThread.has(s.thread_id)) errors.push(`dedup: thread ${s.thread_id} printed at ${seenThread.get(s.thread_id)} and ${s._where}`); else seenThread.set(s.thread_id, s._where);
  }
  for (const [k, list] of [["trends.india", E.trends?.india], ["trends.world", E.trends?.world], ["betting", E.betting]]) {
    (list || []).forEach((t, i) => {
      if (t.thread_id && seenThread.has(t.thread_id)) errors.push(`dedup: ${k}[${i}] repeats thread ${t.thread_id} from ${seenThread.get(t.thread_id)}`);
      else if (t.thread_id) seenThread.set(t.thread_id, `${k}[${i}]`);
    });
  }
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const sim = jaccard(items[i].headline, items[j].headline);
    if (sim >= 0.6) errors.push(`dedup: near-identical headlines at ${items[i]._where} and ${items[j]._where} (${sim.toFixed(2)})`);
  }
  const heads = items.map(s => s.headline.toLowerCase());
  const trendTerms = [...(E.trends?.india || []), ...(E.trends?.world || [])];
  const seenTerm = new Set();
  for (const t of trendTerms) {
    const term = t.term.toLowerCase();
    if (seenTerm.has(term)) errors.push(`dedup: trend "${t.term}" listed twice`);
    seenTerm.add(term);
    if (term.length >= 5 && heads.some(h => h.includes(term))) errors.push(`dedup: trend "${t.term}" is already a story headline; refill with the next trend`);
  }

  // Chronology: NEXT is the earliest confirmed future fixture, LAST the latest completed one.
  for (const [ent, c] of Object.entries(E.chronology || {})) {
    const fx = (E.fixtures || []).filter(f => f.entity === ent && !f.time_tbc);
    if (c.next) {
      const t = Date.parse(c.next.when_utc);
      if (!(t > cut - 6 * 36e5)) errors.push(`chronology: ${ent}.next (${c.next.when_utc}) is not after the information cut`);
      const earlier = fx.filter(f => Date.parse(f.when_utc) > cut && Date.parse(f.when_utc) < t);
      for (const f of earlier) errors.push(`chronology: ${ent}.next is ${c.next.label} but "${f.label}" at ${f.when_utc} comes first`);
      if (fx.length && !fx.some(f => f.when_utc === c.next.when_utc)) warnings.push(`chronology: ${ent}.next is not in the fixture list`);
    }
    if (c.last && Date.parse(c.last.when_utc) > cut) errors.push(`chronology: ${ent}.last (${c.last.when_utc}) is after the information cut`);
  }
  for (const f of E.fixtures || []) if (Number.isNaN(Date.parse(f.when_utc))) errors.push(`fixtures: bad time ${f.when_utc}`);

  // The editor's note runs only on a big day, named from config paper.editor.big_days.kinds (Parth, 1 Oct)
  if (E.editor_note) {
    let K = {}; try { K = read("config/house.json").paper?.editor?.big_days?.kinds || {}; } catch {}
    if (!E.big_day) errors.push("editor_note: only on a big day; set big_day {kind, why} or drop the note");
    else if (!K[E.big_day.kind]) errors.push(`editor_note: big_day.kind "${E.big_day.kind}" is not one of ${Object.keys(K).join(", ")}`);
    // One point, made once (from 2 Oct 2026, Parth: the 1 Oct note "read too AI"): two sentences and 35 words at most.
    if (E.date >= "2026-10-02") {
      const n = String(E.editor_note).trim().split(/\s+/).length, s = String(E.editor_note).split(/[.!?](?:\s|$)/).filter(x => x.trim()).length;
      if (n > 35 || s > 2) errors.push(`editor_note: ${n} words in ${s} sentences; the note is one point in two sentences and 35 words at most (EDITORIAL.md, The editor's note)`);
      if (/spare a thought|our (hearts|thoughts)|read [A-Z][\w ]+ (before|first)/i.test(E.editor_note)) errors.push("editor_note: no sentimental turn and no reading order (EDITORIAL.md, The editor's note)");
    }
  }
  // Glance targets must exist
  const targets = new Set([...items.map(s => s.id), ...Object.keys(E.sections || {}), "front", "week", "fixtures", "madrid", "paddock", "tables", "ledger", "sky", "screen", "talk", "betting", "house", "deuce", "crease"]);
  for (const g of E.glance || []) if (!targets.has(g.target)) errors.push(`glance: target ${g.target} does not exist`);
  // From the 13 Oct 2026 edition (Parth, from kylo's Sixty Seconds): each line is a plain headline of at most 14 words
  // naming who and what, and its subject (the words naming who or what) prints bold.
  // From the 13 Oct 2026 edition: 7 to 11 lines, 8 to 10 on most days (Parth, 12 Oct; the schema allows 5 to 11 so the
  // older editions stay valid).
  if (E.date >= "2026-10-13" && (E.glance || []).length < 7) errors.push(`glance: ${(E.glance || []).length} lines; The day in a minute needs 7 to 11 (8 to 10 on most days)`);
  if (E.date >= "2026-10-13") for (const g of E.glance || []) {
    const n = String(g.line || "").split(/\s+/).filter(Boolean).length;
    if (n > 14) errors.push(`glance: "${g.line}" is ${n} words; a day-in-a-minute line is a plain headline of 14 words or fewer naming who and what`);
    if (!g.subject) warnings.push(`glance: "${g.line}" has no subject (the words naming who or what it is about, copied from the line; printed bold)`);
    else if (!String(g.line).includes(g.subject)) warnings.push(`glance: subject "${g.subject}" is not copied exactly from its line "${g.line}"`);
  }

  // Figures keep their meaning (Parth, 19 Oct 2026, from the 20 Oct edition). That day the story said Anthropic put 5%
  // of its shares into a fund, up to 2% more for each 50% rise in value, and roughly 20% to good causes in total; the
  // headline made it "5%... rising to about 20% as it grows" and the House Note "gave a fifth of itself to a fund", and
  // the podcast repeated it. Code cannot tell what a figure means, so each one in a headline, a day-in-a-minute line or
  // the House Note is shown beside the story's own sentences with the same number, and the run says in its own words
  // what it counts in checks.figures {where, figure, means}, fixing the line when the two disagree.
  if (E.date >= "2026-10-20") {
    const FIG = /(?:[₹$£€]\s?[\d.,]*\d(?:\s?(?:lakh crore|lakh|crore|billion|million|bn|trillion))?)|(?:\b\d[\d.,]*(?:\s?(?:%|per cent|lakh crore|crore|lakh|billion|million|trillion)))|\b(?:a|one|two|three)[- ](?:half|third|quarter|fifth|tenth)s?\b|\b(?:halved|doubled?|tripled?|quadrupled)\b/gi;
    const FRAC = { half: ["50%", "half"], third: ["33%", "third"], quarter: ["25%", "quarter"], fifth: ["20%", "fifth"], tenth: ["10%", "tenth"], halved: ["half", "halv"], double: ["doubl", "twice"], doubled: ["doubl", "twice"], triple: ["tripl", "three times"], tripled: ["tripl", "three times"], quadrupled: ["quadrupl", "four times"] };
    const keysOf = f => { const w = f.toLowerCase().match(/[a-z]+$/)?.[0]; if (FRAC[w] && !/\d/.test(f)) return FRAC[w]; const d = f.match(/\d[\d.,]*/)?.[0].replace(/[.,]$/, ""); return d ? [d] : []; };
    const body = s => [s.short, s.text, ...(s.more || []), s.why?.text].filter(Boolean).join(" ");
    // a number matches only whole ("20" is not in "$200"), and a bare number not as a date ("Tuesday 20 October")
    const has = (x, k) => { const t = x.toLowerCase(); return k.some(y => (/^\d/.test(y) ? new RegExp(`(?<![\\d.,])${y.replace(/[.,%]/g, c => `\\${c}`)}(?![\\d]|,\\d| (?:january|february|march|april|may|june|july|august|september|october|november|december))`).test(t) : t.includes(y))); };
    const sentenceOf = (t, f) => String(t || "").split(/(?<=[.!?])\s+/).find(x => x.includes(f)) || String(t || "");
    const said = (s, f) => (s ? body(s) : "").split(/(?<=[.!?])\s+/).filter(x => has(x, keysOf(f))).slice(0, 2);
    const want = [];
    for (const s of items.filter(i => i._kind !== "line")) for (const m of String(s.headline || "").matchAll(FIG)) want.push({ where: `headline:${s.id}`, figure: m[0].trim(), line: s.headline, story: s });
    for (const g of E.glance || []) for (const m of String(g.line || "").matchAll(FIG)) want.push({ where: `glance:${g.target}`, figure: m[0].trim(), line: g.line, story: items.find(i => i.id === g.target) });
    for (const m of String(E.house_note || "").matchAll(FIG)) { const f = m[0].trim(), k = keysOf(f); want.push({ where: "house_note", figure: f, line: E.house_note, story: items.find(i => i._kind !== "line" && has(body(i), k)) }); }
    const ans = E.checks?.figures || [];
    for (const x of want) {
      if (ans.some(a => a.where === x.where && a.figure === x.figure && String(a.means || "").trim().length >= 12)) continue;
      const lines = said(x.story, x.figure);
      errors.push(`figures: ${x.where} says "${x.figure}" in "${sentenceOf(x.line, x.figure).slice(0, 180)}". The story's text: ${lines.length ? lines.map(l => `"${l.slice(0, 220)}"`).join(" ") : "(the story's text never gives it; it must come from the article)"}. If they disagree, fix the line; then answer checks.figures {where: "${x.where}", figure: "${x.figure}", means: "what it counts, of what, by when, in your words"}`);
    }
  }

  // Tennis: NEXT EVENT when no match is confirmed
  for (const p of E.tennis?.players || []) if (!p.next_match && !p.next_event && !p.note) warnings.push(`tennis: ${p.name} has no next match, next event or note`);

  // Screen: verdict "early" when fewer than 3 reviews is a judgement; just check languages via schema.

  // Banned patterns and empty strings
  for (const [path, str] of walkStrings(E, "", [])) {
    if (!str.trim()) { errors.push(`empty: ${path}`); continue; }
    for (const w of BANNED_WORDS) if (new RegExp(`\\b${w}\\b`, "i").test(str)) errors.push(`banned word "${w}" at ${path}`);
    for (const [re, name] of BANNED_PATTERNS) {
      const m = str.match(re);
      if (m && !(name === "process or absence language" && /TBD/.test(m[0]) && ALLOW_TBD.test(str))) errors.push(`${name} at ${path}: "${m[0]}"`);
    }
  }

  // Coverage minimums from Parth's review of 25 Sep. Each can be waived only with a written reason in
  // coverage_waivers.<key> (never printed), so a thin section is a decision, not an accident.
  const weekend = ["fri", "sat", "sun"].includes(E.weekday);
  const OD = E.date >= "2026-10-05", OD_FILMS = E.snapshot?.cinema?.value?.films || [];
  if (OD) {
    if (!E.snapshot?.cinema) warnings.push("snapshot: cinema is missing; In Cinemas shows only the edition's verdicts");
    for (const s of E.screen || []) {
      if (s.coming_soon) errors.push(`screen: "${s.title}" is coming_soon; from 5 Oct 2026 Coming Up is found by code, so screen carries only films in cinemas`);
      else if (OD_FILMS.length && !OD_FILMS.some(f => (s.tmdb_id && s.tmdb_id === f.tmdb_id) || sameFilm(s.title, f.title))) warnings.push(`screen: "${s.title}" is not in snapshot.cinema; it prints after the listed films`);
      if (s.critics && !s.critics.length) errors.push(`screen: "${s.title}" has an empty critics list; leave it out`);
    }
  }
  const count = id => (E.sections?.[id]?.stories?.length || 0) + (E.sections?.[id]?.briefs?.length || 0);
  const need = [
    ["pitch", count("pitch") >= 2, "The Wider Pitch needs at least 2 items"],
    ["sidelines", count("sidelines") >= 2, "The Sidelines needs at least 2 items"],
    // From the 5 Oct 2026 edition (Off Duty, Parth 3-4 Oct): `screen` is the verdicts on the films in cinemas that
    // /api/live/cinema lists (in the snapshot); Coming Up, Streaming and Stage are found by code, so no coming_soon.
    ...(OD ? [["screen", (E.screen || []).filter(x => !x.coming_soon).length >= Math.min(3, OD_FILMS.length), `In Cinemas needs a verdict on at least ${Math.min(3, OD_FILMS.length)} of the films in snapshot.cinema`]]
      : [["screen", (E.screen || []).filter(x => !x.coming_soon).length >= (weekend ? 5 : 3), `Screen & Stage needs at least ${weekend ? 5 : 3} current titles`],
        // From 29 Sep 2026 (Parth, 28 Sep): 2 to 4 Coming soon titles every day.
        ["screen_soon", E.date <= "2026-09-28" || (E.screen || []).filter(x => x.coming_soon).length >= 2, "Screen & Stage needs at least 2 Coming soon titles (coming_soon: true)"]]),
    ["talk", (E.trends?.india?.length || 0) >= 5 && (E.trends?.world?.length || 0) >= 5, "Talk of the Day needs at least 5 India and 5 world trends"],
    ["betting", (E.betting?.length || 0) >= 8, "The Betting Window needs 8 to 10 markets"],
    ["ledger_notes", ["Sensex", "Nifty 50", "Nasdaq-100"].some(n => E.sections?.ledger?.data?.notes?.[n]), "The Ledger needs driver notes (sections.ledger.data.notes) for the indices"],
  ];
  for (const [key, met, msg] of need) {
    if (met) continue;
    const w = E.coverage_waivers?.[key];
    if (!w) { errors.push(`coverage: ${msg}, or explain in coverage_waivers.${key}`); continue; }
    // From 29 Sep 2026 a thin section shows the working (Parth, 28 Sep): the stories considered and why each fell
    // short, or, when there were none, where Bhide looked. Floors are unchanged; a thin section is printed thin.
    if (E.date > "2026-09-28" && !((w.considered || []).length >= 2 || (w.looked_at || []).length >= 2))
      errors.push(`coverage_waivers.${key}: a thin section needs {why, considered: ["candidate: why it fell short", ...]} (at least two), or {why, looked_at: [pages or searches]} (at least two) when there was nothing to consider`);
  }
  // The usual upper end of each section (config section_ranges): a warning, never an error.
  let RG = {};
  try { RG = read("config/house.json").section_ranges || {}; } catch {}
  const over = (key, n, max, what) => { if (max && n > max) warnings.push(`long: ${RG[key]?.label || key} has ${n} ${what}; its usual range tops out at ${max}. Keep the strongest and move the rest to briefs, or keep it if the news is that big.`); };
  over("front", 1 + (E.front?.seconds?.length || 0) + (E.front?.briefs?.length || 0), RG.front?.max_items, "items");
  for (const k of ["madrid", "pitch", "sidelines"]) over(k, count(k), RG[k]?.max_items, "items");
  for (const k of ["dateline", "desh", "videsh", "back"]) over(k, E.sections?.[k]?.stories?.length || 0, RG[k]?.max_stories, "full stories");
  // From the 2 Oct 2026 edition Dateline is two sections and Bhide files each story himself (Parth, 1 Oct): Desh for
  // India, Videsh for the world (EDITORIAL.md, Section briefs). Dateline stays readable in older editions only.
  if (E.date >= "2026-10-02") {
    const filed = [...items.filter(x => x.section === "dateline"), ...(E.sections?.dateline?.lines || [])];
    if (filed.length || Object.keys(E.sections?.dateline || {}).length) errors.push(`sections: Dateline is retired from 2 Oct 2026; file each story in desh (India) or videsh (the world)${filed.length ? ` (${filed.map(x => x.id).join(", ")})` : ""}`);
  }
  // From the same edition Tech & AI is three sections Bhide files to (Parth, 1 Oct): AI (ai), Tech (tech) and
  // Sales & SaaS (sales), in place of The Workshop and The Pipeline (EDITORIAL.md, Section briefs).
  if (E.date >= "2026-10-02") for (const [old, name, now] of [["workshop", "The Workshop", "ai (AI) or tech (Tech)"], ["pipeline", "The Pipeline", "sales (Sales & SaaS)"]]) {
    const filed = [...items.filter(x => x.section === old), ...(E.sections?.[old]?.lines || [])];
    if (filed.length || Object.keys(E.sections?.[old] || {}).length) errors.push(`sections: ${name} is retired from 2 Oct 2026; file each story in ${now}${filed.length ? ` (${filed.map(x => x.id).join(", ")})` : ""}`);
  }
  // From the 3 Oct 2026 edition (Parth, after Fern): the lead's stamp is the lead's only, and a highlight is a phrase
  // found exactly in its story's text, on at most four stories (EDITORIAL.md, The lead's stamp and the highlighter).
  if (E.date >= "2026-10-03") {
    const all = [E.front?.lead, ...(E.front?.seconds || []), ...Object.values(E.sections || {}).flatMap(x => x?.stories || [])].filter(Boolean);
    for (const x of all) {
      if (x.stamp && x !== E.front?.lead) warnings.push(`stamp: only the lead carries a stamp (${x.id})`);
      if (x.highlight && ![x.short, ...(x.more || [])].some(t => String(t || "").includes(x.highlight))) errors.push(`highlight: "${x.highlight}" is not in the text of ${x.id}; copy it exactly from short or more`);
    }
    const n = all.filter(x => x.highlight).length; if (n > 4) errors.push(`highlight: ${n} stories carry a highlight; four at most`);
  }
  // From the 3 Oct 2026 edition (Parth: "label world rows by country"): every World trend names its country (`geo`).
  // A warning on 3 Oct while the run learns it, an error from 4 Oct.
  if (E.date >= "2026-10-03") for (const t of E.trends?.world || []) if (!t.geo) (E.date >= "2026-10-04" ? errors : warnings).push(`trends: World row "${t.term}" has no geo (the country it trends in)`);
  // From the 4 Oct 2026 edition (Parth, 3 Oct: odds on "every upcoming match, found automatically", live from the next
  // edition): the snapshot carries /api/live/odds so a past edition shows the prices of its day. A warning, never a
  // block: when neither Kalshi nor Polymarket answers, the page simply shows no odds.
  if (E.date > "2026-10-03" && E.snapshot && !E.snapshot.odds?.value) warnings.push("snapshot: odds is missing (Kalshi and Polymarket both failed, or the snapshot was not re-run); the page shows no odds for past readers");
  // From the 3 Oct 2026 edition (Parth, 3 Oct: "I don't want any credit card upcoming bill updates here, only things
  // that are important"): Your Desk carries no routine bills (EDITORIAL.md, Your Desk), and Before You Go is retired.
  if (E.date >= "2026-10-03") {
    const BILL = /\b(card|credit card)\b[^.]*\b(bill|statement|due|dues|payment)\b|\bminimum (amount )?due\b|\bauto-?pay\b|\bauto-?debit\b|\bmaintenance bill\b|\b(electricity|water|gas|broadband|phone|mobile) bill\b/i;
    for (const d of E.desk || []) if (BILL.test(d.text || "") && !/\b(failed|declined|bounced|late fee|penalty|overcharged|wrong charge|fraud|dispute)/i.test(d.text || "")) errors.push(`desk: routine bills stay out of Your Desk (from 3 Oct 2026): "${d.text}"`);
    if (E.before_you_go) warnings.push("before_you_go: Before You Go is retired from 3 Oct 2026 and is not printed; leave it out");
    if (E.desk?.length) warnings.push("desk: Your Desk is retired from 3 Oct 2026 and is not printed; leave it out (and leave Gmail and Calendar alone)");
  }
  if (OD) { let M = 8; try { M = read("config/house.json").offduty?.cinema?.max || 8; } catch {} over("screen", (E.screen || []).length, M, "films in cinemas"); }
  else over("screen", (E.screen || []).filter(x => !x.coming_soon).length, weekend ? RG.screen?.max_weekend : RG.screen?.max_weekday, "current titles");
  over("screen", (E.screen || []).filter(x => x.coming_soon).length, RG.screen?.max_coming_soon, "Coming soon titles");
  for (const g of ["india", "world"]) over("talk", E.trends?.[g]?.length || 0, RG.talk?.max_each, `${g} trends`);
  over("week_ahead", E.week_ahead?.length || 0, RG.week_ahead?.max_items, "items");
  if ((E.betting?.length || 0) > 10) errors.push("coverage: The Betting Window shows at most 10 markets");
  // From 26 Sep 2026 the daily run must show its sweeps (checks) and keep what is still trending in The Betting Window.
  if (E.date > "2026-09-25") {
    const ids = new Set(items.map(s => s.id));
    // a) Every stock, industry and cluster flagged by /api/live/movers (in the snapshot) gets an answer: why it moved,
    //    and the story that covers it, or why it is not news.
    const MV = E.snapshot?.movers?.value;
    if (!MV) errors.push("checks: snapshot.movers is missing; run the snapshot so the market movers can be checked");
    else {
      const answers = E.checks?.movers || [];
      const answered = key => answers.some(a => a.about.toLowerCase().includes(key.toLowerCase()));
      for (const s of MV.stocks || []) if (!answered(s.symbol) && !answered(s.name)) errors.push(`checks.movers: ${s.name} (${s.symbol}) moved ${s.sessions.filter(v => v != null).map(v => v + "%").join(", ")}; say why in checks.movers`);
      for (const c of [...(MV.clusters || []), ...(MV.industries || [])]) if (!answered(c.industry)) errors.push(`checks.movers: ${c.industry} moved together${c.session ? " on " + c.session : ""}; say why in checks.movers`);
      for (const a of answers) if (a.covered_by && !ids.has(a.covered_by)) errors.push(`checks.movers: covered_by "${a.covered_by}" is not an item in this edition`);
    }
    // b) The India money sweep: at least three sources from three different sites, read for this edition.
    const hosts = new Set((E.checks?.money_sweep || []).map(u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return null; } }).filter(Boolean));
    if (hosts.size < 3 && !POOL) errors.push("checks.money_sweep: list the regulator and personal-finance pages read for the India money sweep (at least 3 sites)");
    //    From 29 Sep 2026 (ledger/lessons.json, the TRAI miss): at least one page from each group in config money.groups,
    //    the bodies that set rules on money and the bodies that set prices and charges people pay. A Google News search
    //    restricted to a body's site (site:pib.gov.in) counts for that body.
    if (E.date > "2026-09-28" && !POOL) {
      const G = read("config/house.json").money?.groups || {};
      const sweep = E.checks?.money_sweep || [];
      const hit = (u, h) => { try { const x = new URL(u); const host = x.hostname.replace(/^www\./, ""); return host === h || host.endsWith(`.${h}`) || decodeURIComponent(x.search).includes(`site:${h}`); } catch { return false; } };
      for (const [k, g] of Object.entries(G)) if (!sweep.some(u => (g.hosts || []).some(h => hit(u, h)))) errors.push(`checks.money_sweep: read at least one page from ${g.label} (config money.groups.${k}: ${(g.bodies || []).map(x => x.name).join(", ")})`);
    }
    // c) The national front-page sweep: the India stories leading the national press are in the paper or explained.
    const nat = E.checks?.national || [];
    const natHosts = new Set((E.checks?.national_sweep || []).map(u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return null; } }).filter(Boolean));
    if (natHosts.size < 3 && !POOL) errors.push("checks.national_sweep: list the national front pages read (at least 3 sites)");
    if (nat.length < 5 && !POOL) errors.push("checks.national: record the top India stories from the national front pages (at least 5), each covered or explained");
    for (const n of nat) {
      if (n.covered_by && !ids.has(n.covered_by)) errors.push(`checks.national: covered_by "${n.covered_by}" is not an item in this edition`);
      if (!n.covered_by && !(n.answer && n.answer.length >= 15)) errors.push(`checks.national: "${n.story}" is neither covered (covered_by) nor explained (answer)`);
    }
    // d) India's cricket times come from scripts/cricket-times.mjs (Cricbuzz's schedule, run today). A start time
    // Cricbuzz has announced is printed, never "TBC", and the edition's next match agrees with it to 30 minutes.
    if (E.date > "2026-09-26") {
      let ct = null;
      try { ct = read("ledger/cricket-times.json"); } catch {}
      if (!ct || ct.date !== E.date) errors.push("cricket: run `node scripts/cricket-times.mjs` for India's match times (ledger/cricket-times.json is missing or not from today)");
      else if (ct.error) warnings.push(`cricket: Cricbuzz was unavailable (${ct.error}); times must come from BCCI or ESPNcricinfo`);
      else {
        const ahead = ct.matches.filter(m => Date.parse(m.start) > cut);
        const nx = E.chronology?.india_cricket?.next, first = ahead[0];
        if (first && nx) {
          if (first.time_announced && nx.time_tbc) errors.push(`chronology.india_cricket.next: marked time TBC, but Cricbuzz has ${first.desc} v ${first.opponent} at ${first.ist} IST`);
          if (!nx.time_tbc && Math.abs(Date.parse(nx.when_utc) - Date.parse(first.start)) > 30 * 6e4) errors.push(`chronology.india_cricket.next: ${nx.when_utc} does not match Cricbuzz's ${first.desc} v ${first.opponent} at ${first.start}`);
        }
        for (const f of E.date >= "2026-10-03" ? [] : E.fixtures || []) {
          if (f.entity !== "india_cricket") continue;
          // the closest of India's matches, not the first within 18 hours: two on one day (1 Oct: Asian Games final at
          // 10:00, 3rd ODI at 14:00) made the ODI look four hours wrong, and the run dropped it
          const near = ahead.filter(x => Math.abs(Date.parse(x.start) - Date.parse(f.when_utc)) < 18 * 36e5).sort((a, b) => Math.abs(Date.parse(a.start) - Date.parse(f.when_utc)) - Math.abs(Date.parse(b.start) - Date.parse(f.when_utc)));
          const m = near[0];
          if (m?.time_announced && f.time_tbc) errors.push(`fixtures: "${f.label}" is marked time TBC, but Cricbuzz has it at ${m.ist} IST`);
          else if (m?.time_announced && Math.abs(Date.parse(m.start) - Date.parse(f.when_utc)) > 30 * 6e4) errors.push(`fixtures: "${f.label}" is at ${f.when_utc}, Cricbuzz has ${m.start}`);
        }
        // From 2 Oct 2026 (Parth, 1 Oct: the 3rd ODI was left out because the Asian Games final fell the same morning):
        // every India match in the next seven days is in The Fixture List, not only the next one.
        if (E.date > "2026-10-01" && E.date < "2026-10-03") for (const m of ahead.filter(x => Date.parse(x.start) - cut < 7 * 864e5)) {
          if (!(E.fixtures || []).some(f => f.entity === "india_cricket" && Math.abs(Date.parse(f.when_utc) - Date.parse(m.start)) <= 30 * 6e4))
            errors.push(`fixtures: India's ${m.desc} v ${m.opponent} (${m.series}) at ${m.ist} IST is in the next seven days but not in The Fixture List`);
        }
        // From 29 Sep 2026 (Parth, 28 Sep): The Crease says how many matches each series under way has, and always
        // carries an "After this" row with India's next series.
        if (E.date > "2026-09-28" && ct.series?.length) {
          const rows = E.sections?.crease?.data?.rows || [], txt = r => `${r.label} ${r.text}`;
          const next = ct.series.find(x => !x.now);
          if (next && !rows.some(r => /after this/i.test(r.label) && new RegExp(String(next.opponent || "").split(" ")[0], "i").test(r.text)))
            errors.push(`crease: add an "After this" row (sections.crease.data.rows) with India's next series: ${next.name} from ${next.from} (see ledger/cricket-times.json)`);
          for (const x of ct.series.filter(x => x.now && x.parts.some(p => p.total)))
            if (!rows.some(r => new RegExp(String(x.opponent || "").split(" ")[0], "i").test(txt(r)) && x.parts.some(p => p.total && new RegExp(`\\b${p.total}\\b`).test(txt(r)))))
              warnings.push(`crease: say how many matches the ${x.name} has (${x.parts.filter(p => p.total).map(p => `${p.format} ${p.total}`).join(", ")}) in its row`);
        }
      }
    }
    // Letters to the editor: every letter in today's inbox (scripts/letters.mjs) gets an answer in checks.letters,
    // saying what the editor did with it.
    let inbox = null;
    try { inbox = read("ledger/letters-inbox.json"); } catch {}
    if (inbox?.date === E.date) {
      const done = new Map((E.checks?.letters || []).map(l => [l.id, l]));
      for (const l of inbox.letters || []) {
        const a = done.get(l.id);
        if (!a || !(a.action || "").trim() || a.action.length < 15) errors.push(`checks.letters: letter ${l.id} ("${String(l.text).slice(0, 50)}") has no answer; say what the edition did about it`);
      }
    }
    for (const r of E.letters || []) if (!(E.checks?.letters || []).some(l => l.id === r.letter_id)) errors.push(`letters: reply to ${r.letter_id} is not in checks.letters`);
    // The wider net and the money calendar (ledger/changes.json), from 29 Sep 2026: the run records the broad pages and
    // searches it used, and every change taking effect in the next 30 days that has not been printed is printed or
    // answered in checks.changes. publish.mjs marks it printed.
    if (E.date > "2026-09-28") {
      if ((E.checks?.money_net || []).length < 2 && !POOL) errors.push("checks.money_net: record the pages and searches used for the wider net (at least two): what changed what people in India pay, earn, save, borrow, invest or insure?");
      let cal = null;
      try { cal = read("ledger/changes.json"); } catch {}
      const soon = new Date(Date.parse(E.date + "T00:00:00Z") + 30 * 864e5).toISOString().slice(0, 10);
      for (const c of cal?.changes || []) {
        if (c.printed_on || c.settled || !c.effective || c.effective < E.date || c.effective > soon) continue;
        const a = (E.checks?.changes || []).find(x => x.id === c.id);
        if (!a) errors.push(`checks.changes: "${c.what.slice(0, 80)}" (${c.who}, from ${c.effective}) takes effect within 30 days and has not been printed; print it and record {id: "${c.id}", covered_by}, or say why it is no longer news in {id, action}`);
        else if (a.covered_by && !ids.has(a.covered_by)) errors.push(`checks.changes: covered_by "${a.covered_by}" is not an item in this edition`);
        else if (!a.covered_by && !((a.action || "").trim().length >= 15)) errors.push(`checks.changes: ${c.id} needs covered_by or an action saying why it is no longer news`);
      }
    }
    // Tennis next matches (from 30 Sep 2026; Parth, 29 Sep): ESPN's time is printed, and Tennis Explorer is the second
    // opinion (tennis_players in the snapshot). ESPN lists a match in the next three days: it is printed at ESPN's time.
    // Tennis Explorer has a different time: the player's note says so, with that time in IST, so Parth knows to check.
    // Only Tennis Explorer lists one: a warning to check and print it.
    if (E.date > "2026-09-29") {
      const ist = iso => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
      for (const p of E.snapshot?.tennis_players?.value?.players || []) {
        const e = p.next, b = p.backup, soon = x => x && Date.parse(x.when_utc) > cut && Date.parse(x.when_utc) - cut <= 72 * 36e5;
        const P = (E.tennis?.players || []).find(x => x.name === p.name), mine = P?.next_match;
        const say = x => `${x.round ? x.round + " " : ""}v ${x.opponent} at ${x.event}, ${ist(x.when_utc)} IST`;
        if (soon(e)) {
          if (!mine) errors.push(`tennis: ESPN has ${p.name}'s next match (${say(e)}); print it as next_match`);
          else if (!mine.when_utc || Math.abs(Date.parse(mine.when_utc) - Date.parse(e.when_utc)) > 30 * 6e4) errors.push(`tennis: ${p.name}'s next match should be at ESPN's time (${say(e)})`);
          if (soon(b) && p.agree === false && !String(P?.note || "").includes(ist(b.when_utc)))
            errors.push(`tennis: Tennis Explorer has ${p.name}'s match at ${ist(b.when_utc)} IST, not ${ist(e.when_utc)}; say so in one line in the player's note so Parth can check`);
        } else if (soon(b) && !mine) warnings.push(`tennis: only Tennis Explorer lists ${p.name}'s next match (${say(b)}); check the tournament's order of play and print it (time TBC if unconfirmed)`);
      }
    }
    // A followed player's next tournament, from the news (Parth, 13 Oct, from the 14 Oct edition). With no match in a
    // draw, the paper knows his next event only from a report that he has entered, confirmed or pulled out of one. The
    // pool lists each such report (ledger/pool.json tennis_leads); every one is printed as his next_event or answered,
    // a printed next_event names its event, start, outlet and link and has a row in the events table, and it is
    // carried day to day until his match is in a draw, the event starts, or a report says otherwise.
    if (E.date >= "2026-10-14") {
      const TP = E.tennis?.players || [], who = n => TP.find(x => x.name === n), ans = E.checks?.tennis || [];
      const key = x => String(x || "").toLowerCase().replace(/\b(rolex|masters|open|championships?|atp|the|\d{3,4})\b/g, " ").replace(/[^a-z]+/g, " ").trim();
      const inTable = ev => (E.tennis?.events || []).some(r => { const a = key(r.name), b = key(ev); return a && b && (a.includes(b) || b.includes(a) || a.split(" ").some(w => w.length > 3 && b.split(" ").includes(w))); });
      for (const p of TP) {
        const n = p.next_event; if (!n || !(n.event || n.starts || n.url || n.source)) continue; // a plain old-style line is left alone
        const miss = ["event", "starts", "source", "url"].filter(k => !n[k]);
        if (miss.length) { errors.push(`tennis: ${p.name}'s next_event needs ${miss.join(", ")} (the event, its first day YYYY-MM-DD, the outlet that reported it and the link)`); continue; }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(n.starts)) errors.push(`tennis: ${p.name}'s next_event starts "${n.starts}" is not a date (YYYY-MM-DD)`);
        else if (n.starts < E.date && !p.next_match) errors.push(`tennis: ${p.name}'s next event (${n.event}) began on ${n.starts} and he has no match in its draw; leave it out unless a report says he is still playing`);
        else if (Date.parse(n.starts) - Date.parse(E.date) > 120 * 864e5) errors.push(`tennis: ${p.name}'s next event starts ${n.starts}, more than four months off; it is not his next one`);
        if (!/^https?:\/\//.test(n.url)) errors.push(`tennis: ${p.name}'s next_event url must be the report's link`);
        if (!inTable(n.event)) errors.push(`tennis: ${p.name}'s next event "${n.event}" needs a row in tennis.events (its dates and place)`);
      }
      let pl = null; try { pl = read("ledger/pool.json"); } catch {}
      // (from the 30 Dec 2026 edition; Parth, 28 Dec: "Why is the Alcaraz match not showing up for today?") a report of
      // a followed player's match, exhibitions included, is answered by his next_match or last_match printed from it
      // (or one the feeds list against the same opponent), or a skip; and his note cannot stay yesterday's word for word
      const NEWS_FROM = "2026-12-30", MATCH_ON = E.date >= NEWS_FROM;
      const snapOf = n => (E.snapshot?.tennis_players?.value?.players || []).find(x => x.name === n);
      const sur = n => String(n || "").split(" ").pop().toLowerCase();
      if (MATCH_ON) for (const p of TP) for (const [k, m] of [["next_match", p.next_match], ["last_match", p.last_match]]) {
        if (!m || !(m.source || m.url || k === "last_match")) continue; // a next_match from ESPN (no outlet) is checked above
        const miss = ["text", "event", "opponent", "source", "url"].filter(f => !m[f]);
        if (k === "last_match" && typeof m.won !== "boolean") miss.push("won (true or false)");
        if (!m.when_utc && !/^\d{4}-\d{2}-\d{2}$/.test(m.date || "")) miss.push("date (YYYY-MM-DD, IST)");
        if (miss.length) errors.push(`tennis: ${p.name}'s ${k} from the news needs ${miss.join(", ")}`);
        if (k === "next_match" && m.event && !inTable(m.event)) errors.push(`tennis: ${p.name}'s next match is at "${m.event}"; give it a row in tennis.events (its dates and place; level "Exhibition" for one)`);
        if (k === "next_match" && m.when_utc && !((m.time_sources || []).length >= 2)) errors.push(`tennis: ${p.name}'s next_match has a time (${m.when_utc}); print a time only when two outlets agree (time_sources: [two outlets]), else leave when_utc out and say "time TBC"`);
      }
      const prevNote = {}, staleSaid = new Set();
      if (MATCH_ON) { const PEd = (() => { const d = readdirSync(new URL("content/editions/", `file://${root}`)).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `${E.date}.json`).sort().pop()?.slice(0, 10); return d ? prevEdition(d) : null; })(); for (const q of PEd?.tennis?.players || []) prevNote[q.name] = q.note || ""; }
      if (pl?.date === E.date) for (const l of pl.tennis_leads || []) {
        const p = who(l.player), a0 = ans.find(x => x.id === l.id);
        if (MATCH_ON && l.kind === "match") {
          if (a0?.skip && a0.skip.trim().length >= 12) continue;
          const urls = [p?.next_match?.url, p?.last_match?.url].filter(Boolean);
          const S = snapOf(l.player), opps = [S?.next?.opponent, S?.last?.opponent, p?.next_match?.opponent, p?.last_match?.opponent].filter(Boolean).map(sur);
          const fed = opps.some(o => o.length > 2 && String(l.title).toLowerCase().includes(o));
          if (!urls.includes(l.url) && !fed) errors.push(`tennis: [${l.id}] "${l.title}" (${l.outlet || "?"}) reports a match of ${l.player}'s (exhibitions count); print it as his last_match {text, event, round, opponent, won, score, date, source, url} or next_match {text, event, round, opponent, date, source, url; when_utc only with time_sources from two outlets}, or answer checks.tennis {id: "${l.id}", skip: "why not"}`);
          if (p && !staleSaid.has(l.player) && prevNote[l.player] != null && (p.note || "") === prevNote[l.player] && (p.note || "") && staleSaid.add(l.player)) errors.push(`tennis: ${l.player}'s note is yesterday's word for word, but [${l.id}] reports a match of his; say his latest result in it`);
          continue;
        }
        if (p?.next_match) continue; // he has a match in a draw: the report does not change it
        if (p?.next_event?.url && p.next_event.url === l.url) continue;
        const a = ans.find(x => x.id === l.id);
        if (a?.skip && a.skip.trim().length >= 12) continue;
        errors.push(`tennis: [${l.id}] "${l.title}" (${l.outlet || "?"}) may say where ${l.player} plays next; print it as his next_event {text, event, starts, source, url}, or answer checks.tennis {id: "${l.id}", skip: "why it is not his next event"}`);
      }
      // carried from the previous edition until it no longer holds
      const prevDate = readdirSync(new URL("content/editions/", `file://${root}`)).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `${E.date}.json`).sort().pop()?.slice(0, 10);
      const PE = prevDate ? prevEdition(prevDate) : null;
      for (const q of PE?.tennis?.players || []) {
        const was = q.next_event; if (!was?.event || !was.starts || was.starts < E.date) continue;
        const p = who(q.name); if (p?.next_match) continue;
        const k1 = key(p?.next_event?.event), k2 = key(was.event);
        if (k1 && (k1 === k2 || k1.includes(k2) || k2.includes(k1))) continue;
        const a = ans.find(x => x.player === q.name && x.dropped && x.dropped.trim().length >= 12);
        if (a) continue;
        errors.push(`tennis: yesterday's paper had ${q.name}'s next event as ${was.event} (from ${was.starts}, ${was.source}); carry it as next_event, or say why it no longer holds in checks.tennis {player: "${q.name}", dropped: "..."}`);
      }
    }
    // The wire check (from 30 Sep 2026, Parth's review of 29 Sep; scripts/wire-check.mjs): every story the day's news
    // widely agreed on, every story about someone Parth follows from three outlets (lib/trial.js wireCandidates), and
    // every paywalled lead with an open outlet, is carried (a story, a brief or an "Also in" line) or answered in
    // checks.wire with {id, covered_by} or {id, skip} (why it is not for this paper). Replaced by the pool from its date.
    if (E.date > "2026-09-29" && !POOL) {
      let wc = null;
      try { wc = read("ledger/wire-check.json"); } catch {}
      if (!wc || wc.date !== E.date) warnings.push("wire: run `node scripts/wire-check.mjs content/editions/YYYY-MM-DD.json` and answer what it lists (checks.wire)");
      else if (wc.error) warnings.push(`wire: the reading list was unavailable (${wc.error})`);
      else {
        const printed = items, answers = new Map((E.checks?.wire || []).map(w => [w.id, w]));
        for (const c of wc.candidates || []) {
          const a = answers.get(c.id);
          if (a?.covered_by) { if (!ids.has(a.covered_by)) errors.push(`checks.wire: covered_by "${a.covered_by}" is not an item in this edition`); continue; }
          if (a?.skip) { if (a.skip.trim().length < 12) errors.push(`checks.wire: say why "${c.title}" is not for this paper`); continue; }
          if (printed.some(it => matchItem(it, [{ title: c.title }, ...(c.also || []).map(t => ({ title: t }))]))) continue;
          errors.push(`checks.wire: "${c.title}" (${c.n} outlets) is neither in the paper nor answered; print it (a story, a brief or an Also in line) and record {id: "${c.id}", covered_by}, or {id: "${c.id}", skip: "why not"}`);
        }
        // The desk check (from 2 Oct 2026, Parth, after the Ronaldo and Ocon misses): every outlet's top stories are read
        // and answered by event, not matched by words. An item the paper visibly carries passes; every other id must be
        // in checks.top, in a group {ids, covered_by} (an item in this edition) or {ids, skip} (a real reason).
        if (E.date > "2026-10-01" && wc.top) {
          const done = new Map();
          for (const g of E.checks?.top || []) {
            if (g.covered_by && !ids.has(g.covered_by)) errors.push(`checks.top: covered_by "${g.covered_by}" is not an item in this edition`);
            else if (!g.covered_by && !((g.skip || "").trim().length >= 8)) errors.push(`checks.top: say why ${(g.ids || []).slice(0, 3).join(", ")} ${g.ids?.length > 3 ? "and the rest " : ""}are not for this paper`);
            for (const id of g.ids || []) done.set(id, g);
          }
          const open = wc.top.filter(t => !t.carried_by && !done.has(t.id) && !printed.some(it => matchItem(it, [{ title: t.title }])));
          if (open.length) errors.push(`checks.top: ${open.length} of the outlets' top stories are neither in the paper nor answered, e.g. ${open.slice(0, 5).map(t => `[${t.id}] ${t.title}`).join("; ")}; read them (scripts/wire-check.mjs lists them) and answer each group in checks.top`);
        }
        // Leads (1 Oct, after the Ronaldo miss: The Athletic's lead on it had three open outlets and went unanswered).
        // A lead with an open outlet is answered like a candidate; one with none yet cannot be printed, so it may wait.
        for (const l of wc.leads || []) {
          if (!l.id || !l.elsewhere?.length || l.carried_by) continue;
          const a = answers.get(l.id);
          if (a?.covered_by) { if (!ids.has(a.covered_by)) errors.push(`checks.wire: covered_by "${a.covered_by}" is not an item in this edition`); continue; }
          if (a?.skip) { if (a.skip.trim().length < 12) errors.push(`checks.wire: say why lead "${l.title}" is not for this paper`); continue; }
          if (printed.some(it => matchItem(it, [{ title: l.title }, ...l.elsewhere]))) continue;
          errors.push(`checks.wire: lead "${l.title}" (${l.lead_from}; open at ${l.elsewhere.map(e => e.outlet).join(", ")}) is neither in the paper nor answered; print it from the open outlet and record {id: "${l.id}", covered_by}, or {id: "${l.id}", skip: "why not"}`);
        }
      }
    }
    // The pool and the fixed numbers (from config pool.from). Every number comes from config pool, never from here.
    if (POOL) {
      // the long version: under 150 words from the 15 Oct edition (Parth, 14 Oct); earlier editions keep 150 to 260
      const ED = POOLCFG.edition || {}, DP = { ...(POOLCFG.depth || {}), ...(E.date <= "2026-10-14" ? POOLCFG.depth?.until_2026_10_14 : {}) }, skipSec = new Set(ED.uncounted || []);
      const words = x => String(Array.isArray(x) ? x.join(" ") : x || "").split(/\s+/).filter(Boolean).length;
      const deskOf = i => i.section || i._where.match(/^sections\.([a-z_]+)\./)?.[1] || null;
      const counted = items.filter(i => i._kind !== "line" && !skipSec.has(deskOf(i)));
      if (ED.items && (counted.length < ED.items.min || counted.length > ED.items.max))
        errors.push(`numbers: the paper has ${counted.length} stories and briefs (Back Home not counted); it needs ${ED.items.min} to ${ED.items.max} (config pool.edition.items). ${counted.length < ED.items.min ? "Add from the pool" : "Move the weakest to Also in lines"}`);
      for (const [d, r] of Object.entries(ED.desks || {})) {
        const n = counted.filter(i => deskOf(i) === d).length;
        if (n < r.min) errors.push(`numbers: ${d} has ${n} stories and briefs (front page included); it needs at least ${r.min}. The pool lists ${d} stories: print the best`);
        if (n > r.max) errors.push(`numbers: ${d} has ${n} stories and briefs (front page included); at most ${r.max}. Move the rest to Also in lines`);
      }
      const full = items.filter(i => i._kind === "story");
      if (ED.full_stories_min && full.length < ED.full_stories_min) errors.push(`numbers: ${full.length} full stories; at least ${ED.full_stories_min} (the front page's lead and seconds count)`);
      for (const s of full) {
        // the summary (Parth, 13 Oct: "a maximum of 60 words, but 30 doesn't make the cut"), from the 14 Oct edition
        const sw = words(s.short);
        if (E.date >= "2026-10-14" && DP.short_min && (sw < DP.short_min || sw > (DP.short_max || 999))) errors.push(`depth: ${s._where} "${String(s.headline).slice(0, 50)}" has a summary (short) of ${sw} words; write ${DP.short_min} to ${DP.short_max}, fact first`);
        const w = words(s.more);
        if (w < (DP.more_min || 0)) errors.push(`depth: ${s._where} "${String(s.headline).slice(0, 50)}" has a long version of ${w} words; write ${DP.more_min} to ${DP.more_max} from the pool's text (background, figures, who said what, what happens next), never repeating the short version`);
        else if (DP.more_max && w > DP.more_max) errors.push(`depth: ${s._where} has a long version of ${w} words; at most ${DP.more_max} (keep it under ${DP.more_max + 1})`);
      }
      for (const b of items.filter(i => i._kind === "brief")) if (words(b.text) < (DP.brief_min || 0)) errors.push(`depth: ${b._where} "${String(b.headline).slice(0, 50)}" is ${words(b.text)} words; a brief is two sentences, at least ${DP.brief_min} words`);
      if (E.date >= "2026-10-14") {
        const B = E.sections?.back || {}, back = [...(B.stories || []), ...(B.briefs || []), ...(B.lines || [])];
        for (const city of (POOLCFG.quotas || []).filter(q => q.desk === "back").map(q => q.label)) {
          const n = back.filter(x => new RegExp(`^${city}\\b`, "i").test(x.kicker || x.city || "")).length;
          if (n > 3) errors.push(`back: ${n} items for ${city}; at most 3 a city (keep the strongest)`);
        }
      }
      let pl = null; try { pl = read("ledger/pool.json"); } catch {}
      if (!pl || pl.date !== E.date) errors.push("pool: run `node scripts/pool.mjs` for today (ledger/pool.json is missing or not from today)");
      else if (pl.error) warnings.push(`pool: the pool failed (${pl.error}); the numbers still apply`);
      else if (ED.answer_top) {
        const ans = new Map((E.checks?.pool || []).map(a => [a.id, a]));
        // TOP stories, and (from 14 Oct) each story given a source's own place (Ranchi, Prayagraj, Managing Madrid)
        for (const c of pl.clusters.filter(c => c.top || (c.quota && E.date >= "2026-10-14"))) {
          const a = ans.get(c.id);
          if (a?.covered_by) { if (!ids.has(a.covered_by)) errors.push(`checks.pool: covered_by "${a.covered_by}" is not an item in this edition`); continue; }
          if (a?.skip) { if (a.skip.trim().length < 15) errors.push(`checks.pool: say why "${c.title}" is not for this paper, in a reason of its own`); continue; }
          if (items.some(it => matchItem(it, [{ title: c.title }, ...(c.also || []).map(t => ({ title: t }))]))) continue;
          errors.push(`checks.pool: ${c.top ? "top story" : `${c.quota} story`} [${c.id}] "${c.title}" is neither printed nor answered; print it, or record {id: "${c.id}", covered_by} or {id: "${c.id}", skip: "why not"}`);
        }
      }
    }
    // After yesterday's paper: a big move between the last print and the close is printed with its reason
    const AC = POOLCFG.after_close || {};
    if (AC.from && E.date >= AC.from) {
      const prevDate = readdirSync(new URL("content/editions/", `file://${root}`)).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `${E.date}.json`).sort().pop()?.slice(0, 10);
      const moves = afterClose(E, prevDate ? prevEdition(prevDate) : null, POOLCFG);
      const a = E.checks?.after_close;
      if (moves.length) {
        const m = moves.map(x => `${x.name} ${x.points > 0 ? "+" : ""}${x.points} points (${x.pct > 0 ? "+" : ""}${x.pct}%) from yesterday's 14:00 print to the close`).join(", ");
        if (!a?.why || String(a.why).trim().split(/\s+/).length < 8) errors.push(`checks.after_close: after yesterday's paper went to press, ${m}. Find why it moved (the pool's market stories and their text) and print it in the Ledger, then record {why: "the reason, in a sentence", covered_by: "the item's id"}`);
        else if (!ids.has(a.covered_by)) errors.push(`checks.after_close: covered_by "${a.covered_by || ""}" is not an item in this edition; print the move and its reason (a story, a brief or an Also in line) and give its id`);
      }
    }
    // Lessons (ledger/lessons.json): a story the paper missed and still owes is printed, or its lesson is answered with
    // the reason it is no longer news. publish.mjs marks an owed story printed once checks.lessons covers it.
    let lessons = null;
    try { lessons = read("ledger/lessons.json"); } catch {}
    for (const l of lessons?.lessons || []) {
      const o = l.owed;
      if (!o || o.printed_on || o.settled || (o.until && E.date > o.until) || l.reported >= E.date) continue;
      const a = (E.checks?.lessons || []).find(x => x.id === l.id);
      if (!a) errors.push(`checks.lessons: lesson ${l.id} still owes ${o.what}; print it and record {id, covered_by}, or say why it is no longer news in {id, action}`);
      else if (a.covered_by && !ids.has(a.covered_by)) errors.push(`checks.lessons: covered_by "${a.covered_by}" is not an item in this edition`);
      else if (!a.covered_by && !((a.action || "").trim().length >= 15)) errors.push(`checks.lessons: lesson ${l.id} needs covered_by or an action saying why it is no longer news`);
    }
    // d) Markets still trending carry over (ledger/betting-carry.json, written by scripts/betting-candidates.mjs).
    let carry = null;
    try { carry = read("ledger/betting-carry.json"); } catch {}
    if (carry?.date === E.date) {
      const have = new Set((E.betting || []).map(b => b.id));
      const miss = carry.carry.filter(c => !have.has(c.id));
      if (miss.length && !E.coverage_waivers?.betting_carry) errors.push(`coverage: still-trending markets missing from The Betting Window (${miss.map(m => m.title).join("; ")}); keep them with "since", or explain in coverage_waivers.betting_carry`);
    }
  }
  if (E.date > "2026-09-25") {
    // Mondays: the week ahead across the paper's areas, and the Ledger's weekend-and-week card.
    if (E.weekday === "mon") {
      const W = E.week_ahead || [], end = new Date(Date.parse(E.date + "T00:00:00Z") + 6 * 864e5).toISOString().slice(0, 10);
      const areas = new Set(W.map(w => w.area));
      if ((W.length < 6 || areas.size < 3) && !E.coverage_waivers?.week_ahead) errors.push(`coverage: Monday needs The Week Ahead with at least 6 dated items across at least 3 areas (has ${W.length} across ${areas.size}), or explain in coverage_waivers.week_ahead`);
      W.forEach((w, i) => { if (w.date < E.date || w.date > end) errors.push(`week_ahead[${i}]: ${w.date} is outside ${E.date} to ${end}`); });
      const m = E.sections?.ledger?.data?.monday;
      if ((!m?.mood || m.mood.length < 60 || (m.weekend || []).length < 2 || (m.watch || []).length < 2) && !E.coverage_waivers?.monday_ledger)
        errors.push("coverage: Monday needs sections.ledger.data.monday with mood (the market so far today and global cues), weekend (at least 2 things that changed since Friday's close) and watch (at least 2 market dates this week), or explain in coverage_waivers.monday_ledger");
    }
  }
  // Polymarket only from 26 Sep 2026 (Kalshi retired; the page no longer refreshes "ks:" ids).
  if (E.date > "2026-09-25") (E.betting || []).forEach((b, i) => { if (!/^pm:/.test(b.id || "")) errors.push(`betting[${i}]: Polymarket only, id must start with "pm:"`); });

  // Talk of the Day is written in English, with search volume.
  const latin = t => /^[\x20-\x7E\u00C0-\u024F\u2018-\u201D\u2013\u2026₹]+$/.test(t || "");
  for (const [k, list] of [["india", E.trends?.india], ["world", E.trends?.world]]) (list || []).forEach((t, i) => {
    if (!latin(t.term) || !latin(t.what)) errors.push(`trends.${k}[${i}]: write the term and the line in English`);
    if (!t.traffic) errors.push(`trends.${k}[${i}]: add traffic (search volume, e.g. "10K+")`);
  });

  // The information cut is 14:00 IST (runs start then).
  if (E.cut_ist !== "14:00" && !E.coverage_waivers?.cut) errors.push(`cut_ist is ${E.cut_ist}; the information cut is 14:00`);

  // Ledger: a thread only reprints if a key fact changed or a new fact was added.
  if (ledger?.threads?.length) {
    const byId = new Map(ledger.threads.map(t => [t.thread_id, t]));
    for (const s of items) {
      const t = byId.get(s.thread_id);
      if (!t || t.last_printed >= E.date) continue;
      if (!s.facts || !Object.keys(s.facts).length) { errors.push(`ledger: ${s._where} reprints thread ${s.thread_id} (last ${t.last_printed}) without facts`); continue; }
      const changed = Object.entries(s.facts).some(([k, v]) => String(t.facts?.[k]) !== String(v));
      if (!changed) errors.push(`ledger: ${s._where} reprints thread ${s.thread_id} with no changed or new fact`);
    }
    // A follow-up leads with what changed (from 3 Oct 2026; Parth, 2 Oct: "Ronaldo walks out of the national camp: did
    // we not run this yesterday?"). The 2 Oct paper reprinted the walk-out with one new fact (Portugal won 4-2 without
    // him) but its headline, its day-in-a-minute line and its first sentence all told the walk-out again, on Page One.
    if (E.date > "2026-10-02") for (const s of items) {
      const t = byId.get(s.thread_id);
      if (!t || !t.last_printed || t.last_printed >= E.date) continue;
      const before = prevEdition(t.last_printed), was = before ? allItems(before).find(x => x.thread_id === s.thread_id) : null;
      // what was printed last time: the headline and day-in-a-minute line, and for the opening sentence also the old one
      const lead1 = x => String(x || "").split(/(?<=[.!?])\s+/)[0];
      const oldLines = (before?.glance || []).filter(g => g.target === was?.id).map(g => g.line);
      const old = [t.title, was?.headline, ...oldLines].filter(Boolean).join(" ");
      if (s._kind !== "line") {
        if (!s.update?.new) errors.push(`follow-up: ${s._where} continues thread ${s.thread_id} (last printed ${t.last_printed}); add update {since: "${t.last_printed}", new: what changed since then}`);
        else if (s.update.since !== t.last_printed) errors.push(`follow-up: ${s._where} update.since should be ${t.last_printed}, when the thread last printed`);
        if (s._where.startsWith("front.") && !s.update?.front) errors.push(`follow-up: ${s._where} is a follow-up on the Front Page; put it in its section, or say in update.front why what changed is front-page news on its own`);
      }
      if (opens(s.headline, old) || jaccard(s.headline, t.title) >= 0.6) errors.push(`follow-up: ${s._where} headline opens with what was printed on ${t.last_printed} ("${t.title}"); lead with what changed`);
      const first = lead1(s.short || s.text);
      if (first && opens(first, `${old} ${lead1(was?.short || was?.text)}`, 8, 1)) errors.push(`follow-up: ${s._where} first sentence retells the ${t.last_printed} story; open with what changed, background after`);
      (E.glance || []).filter(g => g.target === s.id).forEach(g => {
        if (opens(g.line, old) || oldLines.some(l => jaccard(g.line, l) >= 0.5)) errors.push(`follow-up: the day-in-a-minute line "${g.line}" repeats what was printed on ${t.last_printed}; say what changed`);
      });
    }
  }
  // The market holidays live in config (NSE's list, one year at a time): a daily run cannot add next year's, so it says
  // so from December, and every day if this year's are missing (the Money line would miss a holiday)
  { let HD = []; try { HD = read("config/house.json").markets?.hours?.India?.holidays || []; } catch {}
    const y = Number(String(E.date).slice(0, 4)), has = yr => HD.some(h => String(h.date).startsWith(String(yr)));
    if (y && !has(y)) warnings.push(`config: markets.hours.India.holidays has no ${y} dates; a build session should add NSE's list (DATA.md, nse holidays)`);
    else if (y && String(E.date).slice(5) >= "12-01" && !has(y + 1)) warnings.push(`config: markets.hours.India.holidays has no ${y + 1} dates yet; a build session should add NSE's list when it is out`); }
  // Seasons (Parth, 29 Dec 2026: "it should not keep talking about something that is already over"): a competition's
  // table, standings or title race in the present tense only while it is in season (lib/season.js)
  if (E.date >= SEASONS_FROM && E.snapshot) {
    let C = {}; try { C = read("config/house.json"); } catch {}
    const SE = seasonsOf(E.snapshot, C, Date.parse(`${E.date}T08:30:00Z`)), said = new Set();
    const texts = [...allItems(E).map(it => [it._where, [it.headline, it.dek, it.text, it.more].filter(Boolean).join(" ")]), ...(E.glance || []).map((g, i) => [`glance[${i}]`, typeof g === "string" ? g : g?.text]), ["house_note", E.house_note?.text || E.house_note], ["editor_note", E.editor_note?.text || E.editor_note]];
    for (const [where, t] of texts) for (const x of staleTalk(typeof t === "string" ? t : "", SE)) if (!said.has(where + x.key) && said.add(where + x.key)) errors.push(`seasons: ${where} says "${x.sentence.slice(0, 140)}", but ${x.label} is ${stageWords(x.stage)}; put it in the past tense ("finished second") or leave it out (DESK.md, Seasons)`);
  }
  return { errors, warnings };
}

// CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let file = process.argv[2];
  if (!file) {
    const eds = existsSync(new URL("content/editions/", `file://${root}`)) ? readdirSync(new URL("content/editions/", `file://${root}`)).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort() : [];
    file = eds.length ? `content/editions/${eds.at(-1)}` : "content/latest.json";
  }
  const E = JSON.parse(readFileSync(file, "utf8"));
  let ledger = null;
  try { ledger = read("ledger/story-ledger.json"); } catch {}
  const { errors, warnings } = validateEdition(E, { ledger });
  for (const w of warnings) console.log(`warn  ${w}`);
  for (const e of errors) console.log(`ERROR ${e}`);
  console.log(errors.length ? `\n${file}: ${errors.length} error(s). Do not publish.` : `\n${file}: valid (${warnings.length} warning(s)).`);
  process.exit(errors.length ? 1 : 0);
}
