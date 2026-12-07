// Resized copies of photos (frame slideshow sizes + the admin 320px thumb), cached in server/data/thumbs/
// as <base>-<w>x<h>.jpg and <base>-t320.jpg. A copy is used while it is newer than its original; the copies of a photo
// are deleted only when its original file is deleted (dropOrphans). One background worker fills the cache for new
// photos (ingest) and existing ones (backfill), one photo at a time, waiting while any /photos request is being served.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { all } from './db.js';
import * as ST from './storage.js';

export const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'thumbs');
// The sizes the frame asks for (js/slideshow.js src()): full, half, blurfill, by orientation. Requests snap to this list.
const FRAME = { l: [[1600, 1000], [800, 500], [64, 40]], p: [[800, 1200], [400, 600], [64, 96]] };
const SIZES = FRAME.l.concat(FRAME.p);
const THUMB = { w: 320, h: 320, fit: 'cover', q: 72, tag: 't320' };
const spec = (w, h) => ({ w, h, fit: 'inside', q: 80, tag: w + 'x' + h });
export const thumbSpec = THUMB;

export function snap(w, h) {
  w = Math.round(+w); h = Math.round(+h);
  if (!(w >= 16 && h >= 16 && w <= 2400 && h <= 2400)) return null;
  let best = SIZES[0], bestD = Infinity;
  for (const s of SIZES) { const d = (s[0] - w) ** 2 + (s[1] - h) ** 2; if (d < bestD) { bestD = d; best = s; } }
  return spec(best[0], best[1]);
}
const base = (file) => path.basename(String(file)).replace(/\.\w+$/, '');
const cacheOf = (file, s) => path.join(DIR, base(file) + '-' + s.tag + '.jpg');
const specsFor = (orient) => FRAME[orient === 'p' ? 'p' : 'l'].map((s) => spec(s[0], s[1])).concat([THUMB]);
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return -1; } };
const fresh = (src, dst) => { const d = mtime(dst); return d >= 0 && d >= mtime(src); };

let sharpLib;
const loadSharp = () => (sharpLib !== undefined ? Promise.resolve(sharpLib) : import('sharp').then((m) => (sharpLib = m.default), () => (sharpLib = null)));

// One render per cache file at a time, shared by on-demand requests, ingest and backfill.
const inflight = new Map();
// Resolves to the cached copy's path, or null (no sharp / unreadable original: caller sends the original).
export function ensure(file, s, input) {
  const src = ST.fileOf(file), dst = cacheOf(file, s);
  if (fresh(src, dst)) return Promise.resolve(dst);
  if (inflight.has(dst)) return inflight.get(dst);
  const p = loadSharp().then((sharp) => {
    if (!sharp || !fs.existsSync(src)) return null;
    fs.mkdirSync(DIR, { recursive: true });
    return sharp(input || src).rotate().resize(s.w, s.h, s.fit === 'cover' ? { fit: 'cover' } : { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: s.q }).toFile(dst + '.tmp').then(() => {
        fs.renameSync(dst + '.tmp', dst);
        if (!fs.existsSync(src)) { fs.rmSync(dst, { force: true }); return null; } // original deleted while rendering
        return dst;
      });
  }).catch(() => { fs.rmSync(dst + '.tmp', { force: true }); return null; }).finally(() => inflight.delete(dst));
  inflight.set(dst, p);
  return p;
}
// The original is gone: drop every copy of it (call only right after the original file itself was deleted).
export function remove(file) {
  for (const s of specsFor('l').concat(specsFor('p'))) fs.rmSync(cacheOf(file, s), { force: true });
}
const missing = (file, orient) => { const src = ST.fileOf(file); return specsFor(orient).some((s) => !fresh(src, cacheOf(file, s))); };

// ------------------------------------------------------------------ live requests (the worker waits for them)
let live = 0, liveAt = 0;
export function track(res) {
  live++;
  let done = false;
  const end = () => { if (!done) { done = true; live--; liveAt = Date.now(); } };
  res.on('finish', end); res.on('close', end);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUIET = 300; // ms with no /photos request before the worker takes the next photo

// ------------------------------------------------------------------ worker queue (one photo at a time)
const queue = [], queued = new Set();
let running = false, run = null;
function add(file, orient, front) {
  if (queued.has(file)) return;
  queued.add(file);
  if (front) queue.unshift({ file, orient }); else queue.push({ file, orient });
}
// A photo just stored: make its copies next.
export function ingest(file, orient) { add(file, orient, true); work(); }

// Order: "on this day" photos (shown first by the frame), favourites, photos some screen shows, the rest; newest first.
function ordered() {
  const now = new Date(), md = String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0'), yr = String(now.getFullYear());
  const screens = all('SELECT id FROM devices').map((d) => d.id), off = new Map(screens.map((id) => [id, new Set()]));
  for (const r of all('SELECT screen_id, source_key FROM screen_photo_off')) if (off.has(r.screen_id)) off.get(r.screen_id).add(r.source_key);
  const keys = new Map();
  for (const l of all('SELECT photo_id, source, source_id FROM photo_links')) {
    const k = l.source === 'google-picker' ? 'picker' : l.source === 'google-album' ? (l.source_id == null ? 'kept' : 'album:' + l.source_id) : 'upload';
    (keys.get(l.photo_id) || keys.set(l.photo_id, []).get(l.photo_id)).push(k);
  }
  const shown = (id) => !screens.length || screens.some((s) => (keys.get(id) || []).some((k) => !off.get(s).has(k)));
  const tier = (p) => (p.date && p.date.slice(5, 10) === md && p.date.slice(0, 4) < yr ? 0 : p.fav ? 1 : shown(p.id) ? 2 : 3);
  return all('SELECT id, file, orient, date, fav FROM photos ORDER BY date DESC, id DESC').map((p) => [tier(p), p]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
}
// Queue every photo that is missing a copy. Safe to call any time (server start, after an import): cached ones are skipped.
let retryT = null;
export function backfill(why) {
  if (ST.pausedNow()) { if (!retryT) retryT = setTimeout(() => { retryT = null; backfill(why); }, 60e3); return; }
  const rows = ordered();
  let n = 0;
  for (const p of rows) if (!queued.has(p.file) && missing(p.file, p.orient)) { add(p.file, p.orient, false); n++; }
  if (n) {
    if (!run) run = { start: Date.now(), done: 0, busyMs: 0, total: 0, logged: Date.now() };
    run.total += n;
    console.log('[thumbs] backfill (' + why + '): ' + n + ' of ' + rows.length + ' photos need copies, cache ' + DIR);
  }
  work();
}

async function work() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      while (live > 0 || Date.now() - liveAt < QUIET) await sleep(100);
      if (ST.pausedNow()) { await sleep(60e3); continue; }
      const job = queue.shift();
      queued.delete(job.file);
      const src = ST.fileOf(job.file), t0 = Date.now();
      if (fs.existsSync(src) && missing(job.file, job.orient)) {
        let buf = null;
        try { buf = fs.readFileSync(src); } catch {}
        if (buf) for (const s of specsFor(job.orient)) await ensure(job.file, s, buf);
      }
      if (run) {
        run.done++; run.busyMs += Date.now() - t0;
        if (run.done % 100 === 0 || Date.now() - run.logged > 5 * 60e3) {
          const per = run.busyMs / run.done / 1000, left = queue.length;
          console.log('[thumbs] backfill ' + run.done + '/' + run.total + ', ' + per.toFixed(2) + ' s/photo working, ' + ((Date.now() - run.start) / run.done / 1000).toFixed(2) + ' s/photo wall, ~' + Math.ceil(left * per / 60) + ' min of work left');
          run.logged = Date.now();
        }
      }
      await sleep(0);
    }
    if (run) {
      console.log('[thumbs] backfill done: ' + run.done + ' photos in ' + Math.round((Date.now() - run.start) / 1000) + ' s (' + (run.busyMs / Math.max(1, run.done) / 1000).toFixed(2) + ' s/photo working)');
      run = null;
    }
  } finally { running = false; }
}
export function status() { return { dir: DIR, queued: queue.length, live, run }; }
