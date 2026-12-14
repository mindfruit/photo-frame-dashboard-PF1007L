// Frame diagnostics log: one JSON line per event (boot / error / hb from the page, app_start / crash / trim / mem from
// the kiosk app), so we can see why a frame died. Append-only file, rotated to <file>.1 at ~5 MB (one old file kept).
import fs from 'node:fs';
import path from 'node:path';

export function createLog(file, max = 5 * 1024 * 1024) {
  function append(entry) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { if (fs.statSync(file).size >= max) fs.renameSync(file, file + '.1'); } catch {}
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  }
  // Newest-last lines matching device / since (ISO date or ms), at most `limit`.
  function read({ device, since, limit = 1000 } = {}) {
    const from = since == null || since === '' ? 0 : /^\d+$/.test(String(since)) ? +since : Date.parse(since) || 0;
    const out = [];
    for (const f of [file + '.1', file]) {
      let text = '';
      try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line) continue;
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (device && e.device !== device) continue;
        if (from && Date.parse(e.t) < from) continue;
        out.push(e);
      }
    }
    return out.slice(-Math.max(1, Math.min(1000, +limit || 1000)));
  }
  return { append, read, file };
}

// What a frame sent, cleaned: kind + device checked, server time and sender address added.
export function entryOf(body, ip) {
  const kind = String(body.kind || '');
  if (!/^[\w-]{1,32}$/.test(kind)) return null;
  const device = String(body.device || 'unknown').slice(0, 64);
  const rest = Object.assign({}, body);
  delete rest.kind; delete rest.device; delete rest.t;
  return Object.assign({ t: new Date().toISOString(), device, kind, ip }, rest);
}
