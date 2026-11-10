// The Board: a Vestaboard-style split-flap tab. Server side = sources -> cards -> selector -> grid, per screen.
//   config      settings.board_config (JSON): a source pool, type defaults, and one setup per screen/profile
//   sources     ./sources.js (fetch -> cards), refreshed on their own interval, last good cards kept on failure
//   selector    ./select.js (alert > personal > live/scheduled > ambient)
//   grid        ./charset.js (Vestaboard codes + colour markup), cached in board_cache for restarts/offline
// Frames: GET /api/board?screen=<id> after SSE change {topic:'board'}. Admin: #/flipboard (shown to people as “Flipboard”).
import crypto from 'node:crypto';
import { all, get, run, db, getSetting, setSetting } from '../db.js';
import { cache } from '../fetchers.js';
import * as CS from './charset.js';
import { select, newState, markRevealed, TYPES, TYPE_DEFAULTS } from './select.js';
import { KINDS, LINE_FORMATS } from './sources.js';

db.exec(`CREATE TABLE IF NOT EXISTS board_messages (  -- posted notes (admin / POST /api/board/message)
  id INTEGER PRIMARY KEY, text TEXT NOT NULL, screens TEXT NOT NULL DEFAULT 'all',  -- a screen id or 'all'
  sticky INTEGER NOT NULL DEFAULT 0, urgent INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS board_cache (  -- last good grid per screen (shown after a restart until sources answer)
  screen_id TEXT PRIMARY KEY, grid_json TEXT NOT NULL, card_json TEXT, rendered_at INTEGER NOT NULL,
  flip3d INTEGER, polled_at INTEGER);
CREATE TABLE IF NOT EXISTS board_acks (  -- alerts a screen's tap dismissed (that screen only), until the card expires or goes away
  screen_id TEXT NOT NULL, card_key TEXT NOT NULL, until_at INTEGER, at INTEGER NOT NULL, PRIMARY KEY (screen_id, card_key));
CREATE TABLE IF NOT EXISTS board_fps (  -- last reveal fps sample per screen (POST /api/board/fps from the frame)
  screen_id TEXT PRIMARY KEY, speed TEXT NOT NULL, fps REAL NOT NULL, avg_ms REAL, p5_ms REAL, min_ms REAL,
  cells INTEGER, cap INTEGER, at INTEGER NOT NULL);`);

const PALETTE_NAMES = ['standard', 'bright'];
const FONT_NAMES = Object.keys(CS.FONTS);
const ACCENT_NAMES = ['', 'red', 'amber', 'soft', 'blue', 'green'];
const ALL_TABS = ['home', 'calendar', 'tasks', 'shopping', 'photos', 'control', 'agents', 'kids']; // what "no tabs picked" shows
// Reveal speed presets: concurrent flip cap + stagger (ms between starts) + flip duration (ms).
// Whole-board time for N cells ≈ (N-1)*max(stagger, duration/cap) + duration. Targets for 132 cells: ~4s / ~2s / ~1.2s.
export const REVEAL = {
  relaxed: { cap: 10, stagger: 28, duration: 280 },
  normal:  { cap: 16, stagger: 14, duration: 200 },
  fast:    { cap: 24, stagger: 8,  duration: 140 }
};
export const REVEAL_NAMES = Object.keys(REVEAL);
export function revealPreset(speed) { return REVEAL[speed] || REVEAL.normal; }
export function revealTime(speed, cells = 132, cap, pattern = 'ripple', cols = 22, rows = 6) {
  const r = revealPreset(speed);
  const off = rowOffset(speed);
  if (pattern === 'rows') {
    // Every row sweeps L→R together; adjacent tiles start ~flip_ms/5 apart (~4–6 mid-flip per row). Cap unused.
    return (Math.max(1, cols) - 1) * off + r.duration;
  }
  if (pattern === 'row_by_row') {
    // One row at a time: each row sweeps L→R; next active row starts at previous last-changed start + one offset.
    // All cells changed on a cols×rows board: (cols*rows - 1)*offset + duration.
    const n = Math.max(1, cols) * Math.max(1, rows);
    return (n - 1) * off + r.duration;
  }
  const c = Math.min(64, Math.max(1, +(cap != null ? cap : r.cap) || r.cap));
  const seff = Math.max(r.stagger, r.duration / c);
  return (Math.max(1, cells) - 1) * seff + r.duration;
}
export function poolRevealTime(cells, duration, stagger, cap) {
  const n = Math.max(1, +cells || 1);
  const c = Math.min(64, Math.max(1, +cap || 1));
  const seff = Math.max(+stagger || 0, duration / c);
  return (n - 1) * seff + duration;
}
export function rowOffset(speed) {
  const r = revealPreset(speed);
  return Math.max(1, Math.round(r.duration / 5)); // ~5 tiles mid-flip per row
}
export const REVEAL_PATTERNS = ['ripple', 'rows', 'row_by_row']; // ripple default; rows = parallel; row_by_row = one row at a time
export const FLIP_STYLES = ['3d', 'flat']; // 3d = rotateX+perspective (default); flat = 2D scaleY fold
export const SCREEN_DEFAULTS = {
  enabled: false, tab_after: '', grid: '22x6', cols: 22, rows: 6, flip: true,
  reveal_speed: 'normal', // relaxed | normal | fast (REVEAL); flip_cap follows the preset unless clamped for fps
  reveal_pattern: 'ripple', // ripple | rows | row_by_row
  flip_cap: REVEAL.normal.cap,
  flip_at_once: null, // blank = pattern default; 2–16 caps every pattern
  flip_style: '3d',
  palette: 'standard',
  font: 'solari', // flap font (CS.FONTS)
  shade: 0, // flap shade, -2 darker … 2 lighter (CS.shade)
  gestures: true, // tap = next card (or dismiss an alert); long-press = menu. Off: only the long-press
  night_screen: true, // quiet hours: stay on the Flipboard (dimmed, clock + weather) instead of the night clock
  full: true, // Full screen: on the Board tab the menu rail hides (a tap brings it back for a few seconds)
  types: { alert: true, personal: true, live: true, scheduled: true, ambient: true },
  weights: {}, // blank = the card type's default weight (admin › Flipboard › Card types)
  sources: {}
};

let H = { broadcast() {}, requirePin() { throw new Error('not started'); }, HttpError: Error, send() {} };
let http = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(10e3), headers: { 'User-Agent': 'home-dashboard-board/1' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' from ' + new URL(url).host);
  return r.json();
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const bad = (msg) => { throw new H.HttpError(400, msg); };

// ------------------------------------------------------------------ config
let CFG = null;
export function config() {
  if (CFG) return CFG;
  let c = {};
  try { c = JSON.parse(getSetting('board_config') || '{}') || {}; } catch {}
  c.sources = c.sources || {}; c.types = c.types || {}; c.screens = c.screens || {};
  return (CFG = c);
}
function save(c) { setSetting('board_config', JSON.stringify(c)); CFG = null; }
export function typeDefaults() {
  const t = config().types, out = {};
  for (const k of TYPES) out[k] = Object.assign({}, TYPE_DEFAULTS[k], t[k] || {});
  return out;
}
function screenCfg(id) {
  const s = config().screens[id] || {};
  return Object.assign(clone(SCREEN_DEFAULTS), s, { types: Object.assign({}, SCREEN_DEFAULTS.types, s.types), weights: Object.assign({}, SCREEN_DEFAULTS.weights, s.weights), sources: Object.assign({}, s.sources) });
}
function poolCfg(kind) { return Object.assign({ enabled: KINDS[kind].enabled }, config().sources[kind] || {}); }
const stable = (o) => JSON.stringify(o, Object.keys(o).sort());
// The sources a screen runs, with options = defaults < pool < this screen's overrides.
function screenSources(id) {
  const sc = screenCfg(id), out = [];
  for (const kind of Object.keys(KINDS)) {
    const p = poolCfg(kind), o = sc.sources[kind] || {};
    const on = o.on != null ? !!o.on : !!p.enabled;
    if (!on) continue;
    const opts = Object.assign({}, KINDS[kind].defaultOpts, p.opts || {}, o.opts || {});
    out.push({ kind, opts, hash: kind + ':' + stable(opts) });
  }
  return out;
}
const isProfile = (id) => /^profile:\d+$/.test(id);
function screenRow(id) { return isProfile(id) ? get('SELECT * FROM profiles WHERE id = ?', +id.slice(8)) : get('SELECT * FROM devices WHERE id = ?', id); }
function boardScreens() { return all('SELECT id FROM devices').map((d) => d.id).filter((id) => screenCfg(id).enabled); }

// ------------------------------------------------------------------ source results (shared by screens with the same options)
const store = new Map(); // hash -> { kind, opts, cards, at, error, running, state }
async function refresh(src, now, force) {
  let e = store.get(src.hash);
  if (!e) store.set(src.hash, (e = { kind: src.kind, opts: src.opts, cards: [], at: 0, error: null, running: false, state: {} }));
  const K = KINDS[src.kind];
  if (e.running || (!force && e.at && now - e.at < K.every * 1000)) return;
  e.running = true;
  const td = typeDefaults(), p = poolCfg(src.kind);
  try {
    const cards = await K.fetch({ opts: src.opts, cache, now, http, state: e.state, all, ttl: td.alert.ttl, home: { lat: getSetting('lat'), lon: getSetting('lon') }, key: getSetting('board_key_' + src.kind) });
    e.cards = (cards || []).map((c) => {
      const x = Object.assign({ type: K.type }, c, { source: src.kind });
      if (p.dwell && !c.dwell) x.dwell = +p.dwell;
      if (p.accent != null && p.accent !== '' && !c.accent) x.accent = p.accent;
      if (p.priority && !c.priority) x.priority = +p.priority;
      if (x.type === 'live' && !x.stale_after) x.stale_after = now + td.live.stale * 1000;
      return x;
    });
    e.error = null;
  } catch (err) { e.error = String(err.message || err); } // keep the last good cards
  e.at = now; e.running = false;
}
function postedCards(now) {
  const td = typeDefaults();
  return all('SELECT * FROM board_messages WHERE expires_at IS NULL OR expires_at > ? ORDER BY id', now).map((m) => ({
    type: m.sticky || m.urgent ? 'alert' : 'personal', key: 'post:' + m.id, lines: [m.text], screens: [m.screens], created: m.created_at,
    expires_at: m.expires_at || undefined, urgent: !!m.urgent, priority: m.priority, source: 'post',
    dwell: m.sticky || m.urgent ? td.alert.dwell : td.personal.dwell
  }));
}

// ------------------------------------------------------------------ compose
const states = new Map(), last = new Map(), flip3d = new Map(), uiSeen = new Map(); // uiSeen: which frame bundle each screen runs
const perfWant = new Map(); // screen -> 'idle' | 'blank' (one-shot rAF probe requested by POST /api/board/perf)
function quietNow(id, now) {
  const d = !isProfile(id) && get('SELECT quiet_start, quiet_end FROM devices WHERE id = ?', id);
  const s = (d && d.quiet_start && d.quiet_end) ? d.quiet_start : getSetting('quiet_start'), e = (d && d.quiet_start && d.quiet_end) ? d.quiet_end : getSetting('quiet_end');
  if (!s || !e) return false;
  const n = new Date(now), m = n.getHours() * 60 + n.getMinutes(), a = +s.slice(0, 2) * 60 + +s.slice(3), b = +e.slice(0, 2) * 60 + +e.slice(3);
  return a > b ? (m >= a || m < b) : (m >= a && m < b);
}
function revealFields(sc) {
  const speed = REVEAL_NAMES.includes(sc.reveal_speed) ? sc.reveal_speed : 'normal';
  const r = REVEAL[speed];
  const presetCap = r.cap;
  let cap = Math.min(64, Math.max(1, +sc.flip_cap || presetCap));
  // A clamp only sticks while still on Fast and under the preset; otherwise use the preset cap.
  if (speed !== 'fast' || !sc.reveal_clamped || cap > presetCap) cap = presetCap;
  const pattern = REVEAL_PATTERNS.includes(sc.reveal_pattern) ? sc.reveal_pattern : 'ripple';
  return {
    reveal_speed: speed,
    reveal_pattern: pattern,
    flip_cap: cap,
    flip_stagger: r.stagger,
    flip_ms: r.duration,
    flip_row_offset: rowOffset(speed),
    reveal_clamped: !!(speed === 'fast' && sc.reveal_clamped && cap < presetCap),
    reveal_clamp_note: (speed === 'fast' && sc.reveal_clamped && sc.reveal_clamped.note) || null
  };
}
function dims(sc) {
  if (sc.grid === 'custom') return { cols: Math.min(40, Math.max(8, +sc.cols || 22)), rows: Math.min(16, Math.max(2, +sc.rows || 6)) };
  return { cols: 22, rows: 6 };
}
export function compose(id, now = Date.now(), quiet) {
  const sc = screenCfg(id);
  if (!sc.enabled) return null;
  const td = typeDefaults(), st = states.get(id) || (states.set(id, newState()), states.get(id));
  let cards = postedCards(now);
  for (const s of screenSources(id)) { const e = store.get(s.hash); if (e) cards.push(...e.cards); }
  cards = withoutAcked(id, cards, now);
  const q = quiet != null ? quiet : quietNow(id, now);
  const { card } = select(cards, st, now, { screen: id, types: sc.types, weights: sc.weights, quiet: q, defaults: td });
  const keys = new Set(cards.map((c) => c.key));
  for (const k of Object.keys(st.last)) if (!keys.has(k)) delete st.last[k]; // forget cards that are gone
  const { cols, rows } = dims(sc);
  const shown = card || clockCard(now); // nothing to show (or quiet hours): the time and weather
  const grid = CS.layout(shown.lines, cols, rows, shown.align).grid;
  const accent = card ? (card.accent != null ? card.accent : td[card.type].accent || '') : '';
  return {
    screen: id, cols, rows, cells: grid, quiet: q,
    card: { type: shown.type, key: shown.key, source: shown.source || 'clock', accent },
    night: !!(q && sc.night_screen !== false), // the frame dims the board (night palette) and stays on it
    flip: !!sc.flip, palette: PALETTE_NAMES.includes(sc.palette) ? sc.palette : 'standard',
    full: sc.full !== false, font: FONT_NAMES.includes(sc.font) ? sc.font : 'solari', gestures: sc.gestures !== false,
    shade: CS.SHADES.includes(sc.shade) ? sc.shade : 0,
    flip_style: FLIP_STYLES.includes(sc.flip_style) ? sc.flip_style : '3d',
    flip_at_once: (Number.isInteger(+sc.flip_at_once) && +sc.flip_at_once >= 2 && +sc.flip_at_once <= 16) ? +sc.flip_at_once : null,
    ...revealFields(sc)
  };
}
// Recompose every Board screen; returns the ids whose grid changed (those are cached + broadcast).
export function composeAll(now = Date.now()) {
  const changed = [];
  for (const id of boardScreens()) {
    const p = compose(id, now);
    if (!p) continue;
    const sig = JSON.stringify([p.cells, p.card && p.card.key, p.card && p.card.accent, p.flip, p.flip_cap, p.flip_stagger, p.flip_ms, p.reveal_speed, p.reveal_pattern, p.flip_style, p.flip_at_once, p.palette, p.full, p.font, p.gestures, p.night, p.shade]);
    const prev = last.get(id);
    if (prev && prev.sig === sig) continue;
    p.at = now;
    last.set(id, { sig, payload: p });
    run(`INSERT INTO board_cache (screen_id, grid_json, card_json, rendered_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(screen_id) DO UPDATE SET grid_json = excluded.grid_json, card_json = excluded.card_json, rendered_at = excluded.rendered_at`,
      id, JSON.stringify(p.cells), JSON.stringify(Object.assign({}, p, { cells: undefined })), now);
    changed.push(id);
  }
  return changed;
}
let ticking = false;
export async function tick(now = Date.now(), force = false) {
  if (ticking) return [];
  ticking = true;
  try {
    const seen = new Set(), jobs = [];
    for (const id of boardScreens()) for (const s of screenSources(id)) if (!seen.has(s.hash)) { seen.add(s.hash); jobs.push(refresh(s, now, force)); }
    await Promise.all(jobs);
    for (const h of [...store.keys()]) if (!seen.has(h)) store.delete(h); // options changed / source off
    const changed = composeAll(now);
    if (changed.length) H.broadcast('board');
    return changed;
  } finally { ticking = false; }
}

// ------------------------------------------------------------------ fallback: the time and weather
// When no card is eligible (an empty queue, or quiet hours letting only urgent alerts through) the board shows this:
// "11:58 PM" / "42° CLEAR" from the server's own weather cache (no extra requests). No (or old) weather: the time only.
// Only the minute changes from one minute to the next, so only those tiles flip.
const SKY = { sun: 'CLEAR', moon: 'CLEAR', partly: 'PARTLY CLOUDY', cloud: 'CLOUDY', rain: 'RAIN', snow: 'SNOW', storm: 'STORM', fog: 'FOG' };
export function clockCard(now) {
  const d = new Date(now), h = d.getHours(), m = d.getMinutes();
  const lines = [(h % 12 || 12) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM')];
  const w = cache.weather;
  if (w && w.now != null && (!w.updated || now - +new Date(w.updated) < 3 * 3600e3)) {
    const sky = w.c && w.c[h] ? (SKY[w.c[h]] || String(w.c[h]).toUpperCase()) : '';
    lines.push(w.now + '°' + (sky ? ' ' + sky : ''));
  }
  return { type: 'clock', key: 'clock', source: 'clock', lines };
}

// ------------------------------------------------------------------ taps on the frame (POST /api/board/tap, LAN, no PIN)
// A tap on an alert dismisses it for that screen (board_acks, until the card expires or its source stops emitting it);
// any other tap moves on to the next card now. 600 ms debounce per screen, so hammering doesn't pile up flips.
function withoutAcked(id, cards, now) {
  const rows = all('SELECT card_key, until_at FROM board_acks WHERE screen_id = ?', id);
  if (!rows.length) return cards;
  const keys = new Set(cards.map((c) => c.key)), acked = new Set();
  for (const r of rows) {
    if (!keys.has(r.card_key) || (r.until_at && now >= r.until_at)) run('DELETE FROM board_acks WHERE screen_id = ? AND card_key = ?', id, r.card_key); // gone: a new one shows again
    else acked.add(r.card_key);
  }
  return acked.size ? cards.filter((c) => !acked.has(c.key)) : cards;
}
const lastTap = new Map();
export function tap(id, now = Date.now()) {
  const sc = screenCfg(id);
  if (!sc.enabled) return { action: 'off' };
  if (sc.gestures === false) return { action: 'gestures-off' };
  if (now - (lastTap.get(id) || 0) < 600) return { action: 'debounced' };
  lastTap.set(id, now);
  const cur = (last.get(id) && last.get(id).payload.card) || (compose(id, now) || {}).card;
  let action = 'next';
  if (cur && cur.type === 'alert') {
    const c = [...postedCards(now), ...[...store.values()].flatMap((e) => e.cards)].find((x) => x.key === cur.key);
    run('INSERT INTO board_acks (screen_id, card_key, until_at, at) VALUES (?, ?, ?, ?) ON CONFLICT(screen_id, card_key) DO UPDATE SET until_at = excluded.until_at, at = excluded.at',
      id, cur.key, (c && c.expires_at) || null, now);
    action = 'ack';
  }
  const st = states.get(id) || (states.set(id, newState()), states.get(id));
  st.skip = action === 'next';
  if (composeAll(now).length) H.broadcast('board');
  return { action, card: cur ? cur.key : null };
}

/** Frame: last tile finished for this card key — start the dwell clock from now. */
export function revealed(id, key, now = Date.now()) {
  if (!screenRow(id)) bad('No such screen: ' + id);
  const st = states.get(id) || (states.set(id, newState()), states.get(id));
  return markRevealed(st, String(key || ''), now);
}

// Frame payload: the live one, else the cached last good grid (after a restart), else compose now.
function payloadFor(id) {
  const sc = screenCfg(id);
  if (!sc.enabled) return { screen: id, enabled: false };
  let p = last.get(id) && last.get(id).payload;
  if (!p) {
    const c = get('SELECT * FROM board_cache WHERE screen_id = ?', id);
    if (c && c.card_json) { try { p = Object.assign(JSON.parse(c.card_json), { cells: JSON.parse(c.grid_json), cached: true }); } catch {} }
  }
  if (!p) p = compose(id);
  const sh = (n) => CS.shade(CS.PALETTES[n], p.shade || 0);
  const pals = { [p.palette]: sh(p.palette), night: sh('night'), 'night-red': sh('night-red') };
  const perf = perfWant.get(id) || null;
  if (perf) console.log('[board] perf probe for ' + id + ': ' + perf);
  return Object.assign({ enabled: true }, p, { palettes: pals, accents: CS.ACCENTS, perf });
}
export function screenInfo(id) { return { enabled: screenCfg(id).enabled }; }

export function setPerf(b) {
  const id = String(b.screen || '').slice(0, 64);
  if (!id) bad('screen is required');
  if (!screenRow(id) && id !== 'all') bad('No such screen: ' + id);
  const mode = b.mode == null || b.mode === '' || b.mode === 'off' ? null : String(b.mode);
  if (mode && mode !== 'idle' && mode !== 'blank') bad('perf mode must be idle, blank, or off');
  const ids = id === 'all' ? boardScreens() : [id];
  for (const s of ids) {
    if (mode) perfWant.set(s, mode);
    else perfWant.delete(s);
  }
  H.broadcast('board'); // frames reload payload and run the probe
  return { ok: true, mode: mode || 'off', screens: ids };
}

// Frame reports avg/p5/min frame times for one reveal. Fast under ~30 fps clamps that screen's concurrent cap.
const FPS_FLOOR = 30;
export function recordFps(b, now = Date.now()) {
  const id = String(b.screen || '').slice(0, 64);
  if (!id) bad('screen is required');
  if (!screenRow(id)) bad('No such screen: ' + id);
  const rawSpeed = String(b.speed || '');
  const speed = (rawSpeed === 'idle' || rawSpeed === 'blank') ? rawSpeed
    : (REVEAL_NAMES.includes(rawSpeed) ? rawSpeed : (screenCfg(id).reveal_speed || 'normal'));
  if (speed === 'idle' || speed === 'blank') perfWant.delete(id);
  const fps = Number(b.fps), avg = Number(b.avg_ms), p5 = Number(b.p5_ms), min = Number(b.min_ms);
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) bad('fps must be a number from 0+ to 240');
  const cells = b.cells == null || b.cells === '' ? null : num(b.cells, 0, 640, 'cells');
  const cap = b.cap == null || b.cap === '' ? null : num(b.cap, 0, 64, 'cap');
  run(`INSERT INTO board_fps (screen_id, speed, fps, avg_ms, p5_ms, min_ms, cells, cap, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(screen_id) DO UPDATE SET speed = excluded.speed, fps = excluded.fps, avg_ms = excluded.avg_ms, p5_ms = excluded.p5_ms,
      min_ms = excluded.min_ms, cells = excluded.cells, cap = excluded.cap, at = excluded.at`,
    id, speed, fps, Number.isFinite(avg) ? avg : null, Number.isFinite(p5) ? p5 : null, Number.isFinite(min) ? min : null, cells, cap, now);
  const style = (b.style === 'flat' || b.style === '3d') ? b.style : '?';
  const pat = String(b.pattern || '');
  const dur = Number(b.duration_ms);
  console.log('[board] fps ' + id + ' ' + style + ' ' + (pat ? pat + ' ' : '') + speed + ' ' + fps.toFixed(1) + ' avg=' + (Number.isFinite(avg) ? avg.toFixed(1) : '?') + 'ms p5=' + (Number.isFinite(p5) ? p5.toFixed(1) : '?') + 'ms min=' + (Number.isFinite(min) ? min.toFixed(1) : '?') + 'ms' + (Number.isFinite(dur) && dur > 0 ? ' dur=' + Math.round(dur) + 'ms' : '') + (cap != null ? ' cap=' + cap : ''));
  let clamped = false, note = null;
  if (speed === 'fast' && fps < FPS_FLOOR) {
    const c = clone(config()), sc = Object.assign(clone(SCREEN_DEFAULTS), c.screens[id] || {});
    const preset = REVEAL.fast.cap;
    const cur = Math.min(64, Math.max(1, +sc.flip_cap || preset));
    const next = Math.max(8, Math.floor(cur * 0.75)); // step the cap down; floor at 8
    if (next < cur && sc.reveal_speed === 'fast') {
      note = 'Fast was under 30 fps (' + fps.toFixed(0) + ') on this screen, so flips-at-once was lowered from ' + cur + ' to ' + next + '.';
      sc.flip_cap = next;
      sc.reveal_clamped = { fps, from: cur, to: next, at: now, note };
      c.screens[id] = sc;
      save(c);
      clamped = true;
      console.log('[board] clamp ' + id + ' cap ' + cur + ' → ' + next + ' (fps ' + fps.toFixed(1) + ')');
      // recompose so the frame picks up the new cap
      if (composeAll(now).length) H.broadcast('board');
      else H.broadcast('board-config');
    }
  }
  return { ok: true, fps, clamped, note, cap: screenCfg(id).flip_cap };
}

// ------------------------------------------------------------------ tabs (devices.tabs / profiles.tabs)
function placeTab(id, enabled, after) {
  const row = screenRow(id);
  if (!row) return;
  let tabs = null;
  try { tabs = row.tabs ? JSON.parse(row.tabs) : null; } catch {}
  if (!enabled) { if (!tabs || tabs.indexOf('board') < 0) return; tabs = tabs.filter((t) => t !== 'board'); }
  else {
    if (!tabs) { if (!after) return; tabs = ALL_TABS.slice(); } // "everything" already shows the Board last
    tabs = tabs.filter((t) => t !== 'board');
    const i = after ? tabs.indexOf(after) : -1;
    tabs.splice(i < 0 ? tabs.length : i + 1, 0, 'board');
  }
  if (isProfile(id)) run('UPDATE profiles SET tabs = ? WHERE id = ?', JSON.stringify(tabs), +id.slice(8));
  else run('UPDATE devices SET tabs = ? WHERE id = ?', JSON.stringify(tabs), id);
}
// A profile's Board setup goes to the screen it's applied to (called from server/index.js applyProfile).
export function onApplyProfile(deviceId, profileId) {
  const c = config(), p = c.screens['profile:' + profileId];
  if (!p) return;
  c.screens[deviceId] = clone(p);
  save(c);
}

// ------------------------------------------------------------------ validation
function num(v, lo, hi, label) {
  const n = +v;
  if (v === '' || v == null || !Number.isFinite(n) || n < lo || n > hi) bad(label + ' must be a number from ' + lo + ' to ' + hi);
  return n;
}
function checkText(text, where) {
  const r = CS.check(text, 22, 6);
  if (r.errors.length) bad(where + ': ' + r.errors.join('; '));
}
function readOpts(kind, opts) {
  const K = KINDS[kind], out = {};
  for (const f of K.fields) {
    if (!(f.k in opts)) continue;
    let v = opts[f.k];
    if (f.type === 'lines') {
      if (typeof v === 'string') {
        const L = LINE_FORMATS[f.fmt];
        v = v.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { try { return L.parse(l); } catch (e) { return bad(K.label + ': ' + e.message); } });
      }
      if (!Array.isArray(v)) bad(K.label + ': ' + f.label + ' must be a list');
      if (v.length > 50) bad(K.label + ': at most 50 lines');
      v.forEach((it, i) => { const t = it.text || it.message || it.label; if (t != null) checkText(t, K.label + ' line ' + (i + 1)); });
    } else if (f.type === 'number') v = v === '' || v == null ? undefined : num(v, 0, 100000, f.label);
    else if (f.type === 'check') v = !!v;
    else if (f.type === 'select') { if (!f.opts.some((o) => o[0] === v)) bad(f.label + ': unknown choice ' + v); }
    else v = String(v == null ? '' : v).slice(0, 80);
    if (v !== undefined) out[f.k] = v;
  }
  return out;
}
function readScreen(id, b, cur) {
  const s = Object.assign({}, cur);
  if ('enabled' in b) s.enabled = !!b.enabled;
  if ('tab_after' in b) s.tab_after = String(b.tab_after || '').slice(0, 64);
  if ('grid' in b) { if (!['22x6', 'custom'].includes(b.grid)) bad('Grid must be 22x6 or custom'); s.grid = b.grid; }
  if ('cols' in b) s.cols = num(b.cols, 8, 40, 'Columns');
  if ('rows' in b) s.rows = num(b.rows, 2, 16, 'Rows');
  if ('flip' in b) s.flip = !!b.flip;
  if ('flip_style' in b) {
    if (!FLIP_STYLES.includes(b.flip_style)) bad('Flip style must be one of: ' + FLIP_STYLES.join(', '));
    s.flip_style = b.flip_style;
  }
  if ('flip_at_once' in b) {
    const v = b.flip_at_once;
    if (v === '' || v == null) delete s.flip_at_once;
    else {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 2 && n <= 16) s.flip_at_once = n;
      else delete s.flip_at_once; // out of range or not a whole number → blank (default)
    }
  }
  if ('full' in b) s.full = !!b.full;
  if ('gestures' in b) s.gestures = !!b.gestures;
  if ('night_screen' in b) s.night_screen = !!b.night_screen;
  if ('shade' in b) { const n = Number(b.shade); if (!CS.SHADES.includes(n)) bad('Flap shade must be a whole number from -2 (darker) to 2 (lighter)'); s.shade = n; }
  if ('font' in b) { if (!FONT_NAMES.includes(b.font)) bad('Font must be one of: ' + FONT_NAMES.join(', ')); s.font = b.font; }
  if ('reveal_speed' in b) {
    if (!REVEAL_NAMES.includes(b.reveal_speed)) bad('Reveal speed must be one of: ' + REVEAL_NAMES.join(', '));
    s.reveal_speed = b.reveal_speed;
    s.flip_cap = REVEAL[b.reveal_speed].cap; // picking a speed resets any fps clamp
    delete s.reveal_clamped;
  }
  if ('reveal_pattern' in b) {
    if (!REVEAL_PATTERNS.includes(b.reveal_pattern)) bad('Reveal pattern must be one of: ' + REVEAL_PATTERNS.join(', '));
    s.reveal_pattern = b.reveal_pattern;
  }
  if ('flip_cap' in b && !('reveal_speed' in b)) s.flip_cap = num(b.flip_cap, 1, 64, 'Flips at once');
  if ('palette' in b) { if (!PALETTE_NAMES.includes(b.palette)) bad('Colours must be standard or bright'); s.palette = b.palette; }
  if (b.types) { s.types = Object.assign({}, cur.types); for (const t of TYPES) if (t in b.types) s.types[t] = !!b.types[t]; }
  if (b.weights) {
    s.weights = Object.assign({}, cur.weights);
    for (const t of ['personal', 'live', 'scheduled', 'ambient']) if (t in b.weights) { if (b.weights[t] === '' || b.weights[t] == null) delete s.weights[t]; else s.weights[t] = num(b.weights[t], 0, 100, 'Weight (' + t + ')'); }
  }
  if (b.sources) {
    s.sources = Object.assign({}, cur.sources);
    for (const [k, v] of Object.entries(b.sources)) {
      if (!KINDS[k]) bad('Unknown source ' + k);
      const o = Object.assign({}, s.sources[k]);
      if ('on' in v) { if (v.on == null) delete o.on; else o.on = !!v.on; }
      if ('opts' in v) { if (v.opts == null) delete o.opts; else o.opts = readOpts(k, v.opts); }
      s.sources[k] = o;
    }
  }
  return s;
}

// ------------------------------------------------------------------ admin view
function maskKey(v) { return v ? '…' + String(v).slice(-4) : ''; }
function linesText(kind, opts) {
  const out = {};
  for (const f of KINDS[kind].fields) if (f.type === 'lines') out[f.k] = (opts[f.k] || []).map(LINE_FORMATS[f.fmt].format).join('\n');
  return out;
}
export function adminState(now = Date.now()) {
  const c = config(), td = typeDefaults();
  const status = {};
  for (const e of store.values()) {
    const s = status[e.kind] || (status[e.kind] = { cards: 0, error: null, at: 0 });
    s.cards += e.cards.length; s.error = s.error || e.error; s.at = Math.max(s.at, e.at);
  }
  const caches = Object.fromEntries(all('SELECT * FROM board_cache').map((r) => [r.screen_id, r]));
  const rows = all('SELECT id, name, tabs, last_seen FROM devices ORDER BY last_seen DESC').map((d) => ({ id: d.id, name: d.name || d.id, profile: false, tabs: d.tabs, last_seen: d.last_seen }))
    .concat(all('SELECT id, name, tabs FROM profiles ORDER BY id').map((p) => ({ id: 'profile:' + p.id, name: p.name + ' profile', profile: true, tabs: p.tabs })));
  return {
    kinds: Object.entries(KINDS).map(([k, K]) => ({ kind: k, label: K.label, type: K.type, notes: K.notes, needsKey: !!K.needsKey, every: K.every, fields: K.fields.map((f) => Object.assign({}, f, f.fmt ? { hint: LINE_FORMATS[f.fmt].hint } : {})),
      pool: Object.assign({}, poolCfg(k), { opts: Object.assign({}, K.defaultOpts, poolCfg(k).opts || {}) }), text: linesText(k, Object.assign({}, K.defaultOpts, poolCfg(k).opts || {})),
      key_set: !!getSetting('board_key_' + k), key: maskKey(getSetting('board_key_' + k)), status: status[k] || null })),
    types: td, typeBase: TYPE_DEFAULTS, palettes: PALETTE_NAMES, fonts: CS.FONTS, accents: ACCENT_NAMES,
    reveal: REVEAL, revealNames: REVEAL_NAMES, revealPatterns: REVEAL_PATTERNS, flipStyles: FLIP_STYLES,
    token_set: !!getSetting('board_token'), token: maskKey(getSetting('board_token')),
    messages: all('SELECT * FROM board_messages ORDER BY id DESC').map((m) => Object.assign(m, { type: m.sticky || m.urgent ? 'alert' : 'personal', expired: !!(m.expires_at && m.expires_at <= now) })),
    screens: rows.map((r) => {
      const sc = screenCfg(r.id), p = last.get(r.id), cc = caches[r.id];
      let tabs = null; try { tabs = r.tabs ? JSON.parse(r.tabs) : null; } catch {}
      const card = p ? p.payload.card : cc && cc.card_json ? JSON.parse(cc.card_json).card : null;
      const fps = get('SELECT * FROM board_fps WHERE screen_id = ?', r.id);
      return Object.assign(r, {
        cfg: sc, staticText: sc.sources.static && sc.sources.static.opts ? linesText('static', sc.sources.static.opts).items : null,
        inTabs: !tabs || tabs.indexOf('board') > -1, tabList: tabs || ALL_TABS,
        preview: sc.enabled ? CS.gridText(p ? p.payload.cells : cc ? JSON.parse(cc.grid_json) : compose(r.id, now).cells) : '',
        card, flip3d: flip3d.has(r.id) ? flip3d.get(r.id) : cc ? cc.flip3d : null, polled: cc ? cc.polled_at : null, ui: uiSeen.get(r.id) || null,
        fps: fps || null, reveal_clamped: sc.reveal_clamped || null
      });
    })
  };
}

// ------------------------------------------------------------------ HTTP
let tokenFails = [];
function auth(req) {
  const h = String(req.headers.authorization || '');
  if (!/^Bearer\s+/i.test(h)) return H.requirePin(req);
  tokenFails = tokenFails.filter((t) => Date.now() - t < 10 * 60e3);
  if (tokenFails.length >= 10) throw new H.HttpError(429, 'Too many wrong tokens, try again in 10 minutes');
  const tok = getSetting('board_token'), got = h.replace(/^Bearer\s+/i, '').trim();
  const ok = tok && got.length === tok.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(tok));
  if (!ok) { tokenFails.push(Date.now()); throw new H.HttpError(401, tok ? 'Wrong board token' : 'No board token is set: use the parent PIN (X-PIN) or set a token in admin › Flipboard'); }
}
export function postMessage(b, now = Date.now()) {
  const text = String(b.text == null ? '' : b.text).trim();
  const screen = b.screen == null || b.screen === '' ? 'all' : String(b.screen);
  if (screen !== 'all' && !get('SELECT 1 FROM devices WHERE id = ?', screen)) bad('No such screen: ' + screen + ' (use a screen id or "all")');
  // check it fits the smallest board it goes to
  const ids = screen === 'all' ? boardScreens() : [screen];
  const d = ids.map((id) => dims(screenCfg(id))).reduce((a, x) => (x.cols * x.rows < a.cols * a.rows ? x : a), { cols: 22, rows: 6 });
  const r = CS.check(text, d.cols, d.rows);
  if (r.errors.length) bad(r.errors.join('; '));
  const td = typeDefaults(), sticky = !!b.sticky, urgent = !!b.urgent;
  let exp = null;
  if (!sticky) {
    const hrs = b.ttl_hours == null || b.ttl_hours === '' ? (urgent ? td.alert.ttl / 3600 : td.personal.ttl / 3600) : num(b.ttl_hours, 0.05, 720, 'ttl_hours');
    exp = now + Math.round(hrs * 3600e3);
  }
  const pr = b.priority == null || b.priority === '' ? 0 : num(b.priority, -10, 10, 'priority');
  const x = run('INSERT INTO board_messages (text, screens, sticky, urgent, priority, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', text, screen, sticky, urgent, pr, exp, now);
  return { id: Number(x.lastInsertRowid), type: sticky || urgent ? 'alert' : 'personal', rows: r.rows, expires_at: exp };
}

// Routes under /api/board. h = { send, requirePin, HttpError, broadcast } from server/index.js.
export async function api(req, res, url, parts, body) {
  const M = req.method, send = H.send;
  const done = (topic, extra) => { if (topic) H.broadcast(topic); tick(Date.now()).catch(() => {}); send(res, 200, Object.assign({ ok: true }, extra)); };
  if (M === 'GET' && !parts[1]) { // the frame (LAN, no PIN)
    const id = String(url.searchParams.get('screen') || '').slice(0, 64);
    if (!id) bad('screen is required');
    const f = url.searchParams.get('flip3d');
    if (f === '0' || f === '1') {
      if (flip3d.get(id) !== +f) run('INSERT INTO board_cache (screen_id, grid_json, rendered_at, flip3d, polled_at) VALUES (?, \'[]\', 0, ?, ?) ON CONFLICT(screen_id) DO UPDATE SET flip3d = excluded.flip3d, polled_at = excluded.polled_at', id, +f, Date.now());
      flip3d.set(id, +f);
    }
    const ui = String(url.searchParams.get('ui') || '').replace(/[^\w.-]/g, '').slice(0, 40);
    if (ui && uiSeen.get(id) !== ui) { uiSeen.set(id, ui); console.log('[board] ' + id + ' runs ' + ui); }
    return send(res, 200, payloadFor(id));
  }
  if (M === 'POST' && parts[1] === 'tap') { // the frame (LAN, no PIN, like GET)
    const id = String((body && body.screen) || '').slice(0, 64);
    if (!id) bad('screen is required');
    const r = tap(id);
    return send(res, 200, Object.assign({ ok: true }, r, { board: payloadFor(id) }));
  }
  if (M === 'POST' && parts[1] === 'revealed') { // the frame (LAN, no PIN): last tile finished; start dwell from now
    const id = String((body && body.screen) || '').slice(0, 64);
    if (!id) bad('screen is required');
    const key = String((body && body.key) || '');
    if (!key) bad('key is required');
    return send(res, 200, Object.assign({ ok: true }, revealed(id, key)));
  }
  if (M === 'POST' && parts[1] === 'fps') { // the frame (LAN, no PIN): one reveal's frame-time sample
    return send(res, 200, recordFps(body || {}));
  }
  if (M === 'POST' && parts[1] === 'perf') { // LAN: ask a screen to sample idle or blank rAF fps once
    return send(res, 200, setPerf(body || {}));
  }
  if (parts[1] === 'message') {
    auth(req);
    if (M === 'POST') { const r = postMessage(body); return done('board-config', r); }
    if (M === 'DELETE') {
      const n = parts[2] ? run('DELETE FROM board_messages WHERE id = ?', +parts[2]).changes
        : url.searchParams.get('screen') ? run('DELETE FROM board_messages WHERE screens = ?', url.searchParams.get('screen')).changes : run('DELETE FROM board_messages').changes;
      return done('board-config', { removed: Number(n) });
    }
  }
  H.requirePin(req);
  if (M === 'GET' && parts[1] === 'admin') return send(res, 200, adminState());
  if (M === 'PUT' && parts[1] === 'config') {
    const c = clone(config());
    if (body.sources) for (const [k, v] of Object.entries(body.sources)) {
      if (!KINDS[k]) bad('Unknown source ' + k);
      const o = Object.assign({}, c.sources[k]);
      if ('enabled' in v) o.enabled = !!v.enabled;
      if (v.opts) o.opts = Object.assign({}, o.opts, readOpts(k, v.opts));
      if ('dwell' in v) { if (v.dwell === '' || v.dwell == null) delete o.dwell; else o.dwell = num(v.dwell, 3, 3600, 'Dwell'); }
      if ('accent' in v) { if (!ACCENT_NAMES.includes(v.accent || '')) bad('Unknown accent ' + v.accent); if (v.accent) o.accent = v.accent; else delete o.accent; }
      if ('priority' in v) o.priority = v.priority === '' || v.priority == null ? 0 : num(v.priority, -10, 10, 'Priority');
      c.sources[k] = o;
    }
    if (body.types) for (const [t, v] of Object.entries(body.types)) {
      if (!TYPE_DEFAULTS[t]) bad('Unknown card type ' + t);
      const o = Object.assign({}, c.types[t]);
      for (const [k, val] of Object.entries(v)) {
        if (!(k in TYPE_DEFAULTS[t])) bad('Unknown ' + t + ' setting ' + k);
        if (k === 'accent') { if (!ACCENT_NAMES.includes(val || '')) bad('Unknown accent ' + val); o.accent = val; continue; }
        if (val === '' || val == null) { delete o[k]; continue; }
        o[k] = k === 'floor' ? num(val, 0, 1, t + ' floor') : num(val, 0, 30 * 86400, t + ' ' + k);
      }
      c.types[t] = o;
    }
    const placed = [];
    if (body.screens) for (const [id, v] of Object.entries(body.screens)) {
      if (!screenRow(id)) bad('No such screen: ' + id);
      const prev = c.screens[id] || {};
      c.screens[id] = readScreen(id, v, Object.assign(clone(SCREEN_DEFAULTS), prev));
      if ('enabled' in v || 'tab_after' in v) placed.push([id, c.screens[id].enabled, c.screens[id].tab_after]);
    }
    if (body.token) { if (String(body.token).length < 16) bad('Token must be at least 16 characters'); setSetting('board_token', String(body.token)); }
    if (body.clear_token) setSetting('board_token', null);
    if (body.keys) for (const [k, v] of Object.entries(body.keys)) { if (!KINDS[k] || !KINDS[k].needsKey) bad(k + ' doesn’t take a key'); if (v) setSetting('board_key_' + k, String(v).trim()); }
    if (body.clear_keys) for (const k of [].concat(body.clear_keys)) if (KINDS[k] && KINDS[k].needsKey) setSetting('board_key_' + k, null);
    save(c);
    for (const [id, en, after] of placed) placeTab(id, en, after);
    if (placed.length) H.broadcast('devices');
    return done('board-config');
  }
  if (M === 'POST' && parts[1] === 'copy') {
    const c = clone(config()), from = String(body.from || ''), to = String(body.to || '');
    if (!screenRow(from) || !screenRow(to)) bad('Pick two existing screens');
    const keep = c.screens[to] || {};
    c.screens[to] = Object.assign(clone(Object.assign({}, SCREEN_DEFAULTS, c.screens[from] || {})), { enabled: !!keep.enabled, tab_after: keep.tab_after || '' });
    save(c);
    return done('board-config');
  }
  if (M === 'POST' && parts[1] === 'token') { // make a random token, shown once
    const t = crypto.randomBytes(18).toString('base64url');
    setSetting('board_token', t);
    return done('board-config', { token: t });
  }
  throw new H.HttpError(404, 'Not found');
}

export function start(helpers, opts = {}) {
  H = Object.assign(H, helpers);
  if (opts.http) http = opts.http;
  if (opts.timer === false) return;
  tick(Date.now()).catch((e) => console.error('[board]', e));
  setInterval(() => tick(Date.now()).catch((e) => console.error('[board]', e)), 2000);
}
// for test.js
export const _t = { store, states, last, acks: (id) => all('SELECT * FROM board_acks WHERE screen_id = ?', id), fps: (id) => get('SELECT * FROM board_fps WHERE screen_id = ?', id), setHttp: (f) => { http = f; }, reset() { store.clear(); states.clear(); last.clear(); lastTap.clear(); CFG = null; }, markRevealed };
