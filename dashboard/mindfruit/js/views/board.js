// Board: a Vestaboard-style split-flap grid. The server picks the card and lays out the grid (server/board/);
// this view only draws cells { code, fg? } and flips the ones that changed. Plain ES5-style JS for old WebViews:
// no CSS grid or custom properties (rows of inline-block cells, sizes in a generated <style>).
// Flip = CSS half-flap animation (3d rotateX or flat scaleY), scheduled with setTimeout (timer).
// Ripple uses the speed cap; Rows / One row at a time use a per-column offset. Optional flip_at_once (2–16)
// caps every pattern. 3d needs perspective/rotateX; flat does not. Flip off or unsupported 3d → instant changes.
import { hintShouldShow, hintDone } from './board-hint.js';

(function () {
  'use strict';
  var D = window.DATA;

  // Our screen brings its own rail button (hidden until a screen enables the Flipboard, see device.js) and view section,
  // so upstream's index.html stays untouched.
  (function mount() {
    var rail = document.getElementById('rail'), clock = document.getElementById('railClock'), banners = document.getElementById('banners');
    if (rail && !rail.querySelector('[data-go="board"]')) {
      var b = document.createElement('button');
      b.className = 'rail-item'; b.dataset.go = 'board'; b.hidden = true;
      b.innerHTML = '<svg class="i" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 12h20M7.5 5v14M12 5v14M16.5 5v14"/></svg><span>Flipboard</span>';
      rail.insertBefore(b, clock);
    }
    if (banners && !document.getElementById('view-board')) {
      var sec = document.createElement('section');
      sec.className = 'view view--bleed'; sec.id = 'view-board'; sec.dataset.view = 'board';
      banners.parentNode.insertBefore(sec, banners);
    }
  })();
  var GLYPH = { 0: '' }, A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', P = { 37: '!', 38: '@', 39: '#', 40: '$', 41: '(', 42: ')', 44: '-', 46: '+', 47: '&', 48: '=', 49: ';', 50: ':', 52: "'", 53: '"', 54: '%', 55: ',', 56: '.', 59: '/', 60: '?', 62: '°' };
  for (var i = 0; i < 26; i++) GLYPH[i + 1] = A.charAt(i);
  for (i = 1; i <= 9; i++) GLYPH[26 + i] = String(i);
  GLYPH[36] = '0';
  for (var k in P) GLYPH[k] = P[k];

  var V = { el: null, bd: null, cols: 0, rows: 0, cells: [], want: [], shown: [], busy: [], queue: [], running: 0, p: null, css: '', size: '', stale: false, full: false };
  var CAN3D = (function () {
    try {
      if (window.CSS && CSS.supports && (CSS.supports('transform', 'rotateX(10deg)') || CSS.supports('-webkit-transform', 'rotateX(10deg)')) &&
        (CSS.supports('perspective', '100px') || CSS.supports('-webkit-perspective', '100px'))) return true;
    } catch (e) {}
    var s = document.createElement('div').style;
    try { s.transform = 'rotateX(10deg)'; s.webkitTransform = 'rotateX(10deg)'; s.perspective = '100px'; s.webkitPerspective = '100px'; } catch (e) { return false; }
    return !!((s.transform || s.webkitTransform) && (s.perspective || s.webkitPerspective));
  })();
  // Which built bundle this frame runs (dist/assets/index-<hash>.js), so the server/admin can tell if a frame has reloaded.
  var UI = (function () { var x = document.querySelector('script[src*="/assets/index-"]'); var m = x && /index-([\w-]+)\.js/.exec(x.src); return m ? m[1] : 'dev'; })();
  var CAP = { solari: 0.7109, modern: 0.70, tall: 0.81 }; // cap height / em of mindfruit/css/fonts/flap-*.woff2
  var sig = function (c) { return c ? c.code + ':' + (c.fg || '') : '0:'; };

  // ------------------------------------------------------------ colours + size (one generated stylesheet)
  function styleEl() {
    var s = document.getElementById('board-style');
    if (!s) { s = document.createElement('style'); s.id = 'board-style'; document.head.appendChild(s); }
    return s;
  }
  function palRules(pre, pal) {
    var r = pre + ' .bh{background:' + pal.bg + ';color:' + pal.text + '}' + // top half; the bottom half a touch darker
      pre + ' .bb{background:' + (pal.bg2 || pal.bg) + '}' + pre + ' .bc:after{background:' + (pal.hinge || '#000') + '}';
    for (var f in pal.fg) r += pre + ' .f-' + f + '{color:' + pal.fg[f] + '}';
    for (var t in pal.tile) r += pre + ' .t-' + t + '{background:' + pal.tile[t] + '}';
    return r;
  }
  // Bake the old html.board-night .bd { opacity:.8 } into night palette colours (×0.8 toward black) so
  // animating flaps are not under an opacity ancestor (WebView 106 otherwise repaints the whole grid every frame).
  function dimHex(hex, keep) {
    if (!hex || hex.charAt(0) !== '#' || (hex.length !== 7 && hex.length !== 4)) return hex;
    var h = hex.length === 4 ? '#' + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2) + hex.charAt(3) + hex.charAt(3) : hex;
    var n = parseInt(h.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    r = Math.round(r * keep); g = Math.round(g * keep); b = Math.round(b * keep);
    return '#' + ('000000' + ((r << 16) | (g << 8) | b).toString(16)).slice(-6);
  }
  function dimPal(pal, keep) {
    if (!pal) return pal;
    var o = { bg: dimHex(pal.bg, keep), bg2: dimHex(pal.bg2 || pal.bg, keep), hinge: dimHex(pal.hinge || '#000', keep), text: dimHex(pal.text, keep), fg: {}, tile: {} };
    for (var f in pal.fg) o.fg[f] = dimHex(pal.fg[f], keep);
    for (var t in pal.tile) o.tile[t] = dimHex(pal.tile[t], keep);
    return o;
  }
  function paintStyle() {
    var p = V.p, css = '';
    if (!p || !p.palettes) return;
    css += palRules('.bd', p.palettes[p.palette]);
    if (p.palettes.night) {
      var n = dimPal(p.palettes.night, 0.8);
      css += palRules('.stage[data-mode="nightdash"] .bd', n) + palRules('html.board-night .bd', n);
    }
    if (p.palettes['night-red']) {
      var nr = dimPal(p.palettes['night-red'], 0.8);
      css += palRules('html[data-night="red"] .stage[data-mode="nightdash"] .bd', nr) + palRules('html.board-night[data-night="red"] .bd', nr);
    }
    css += V.size;
    if (css !== V.css) { V.css = css; styleEl().textContent = css; }
  }
  function measure() {
    if (!V.el || !V.cols) return;
    var W = V.el.clientWidth || 1100, H = V.el.clientHeight || 800, gap = V.cols > 30 ? 3 : 5, pad = V.full ? 48 : 56;
    var w = Math.floor((W - pad - gap * (V.cols - 1)) / V.cols), h = Math.floor(w * 1.4);
    if (h * V.rows + gap * (V.rows - 1) > H - pad) { h = Math.floor((H - pad - gap * (V.rows - 1)) / V.rows); w = Math.floor(h / 1.4); }
    h -= h % 2; // even, so each half is a whole number of pixels and both halves cut the same glyph box at the same line
    // Each flap font's caps are 56% of the tile height (CAP = its cap height / em); the font files' line metrics put the caps
    // in the middle of the line box, so every letter, digit and mark sits at the same height, centred on the hinge.
    var fs = '';
    for (var f in CAP) fs += '.bd.font-' + f + ' .bc{font-size:' + Math.round(h * 0.56 / CAP[f]) + 'px}';
    V.size = fs + '.bd .bc{width:' + w + 'px;height:' + h + 'px;margin:0 ' + gap + 'px ' + gap + 'px 0}' +
      '.bd .bc:last-child{margin-right:0}.bd .bd-row:last-child .bc{margin-bottom:0}.bd .bh{height:' + (h / 2) + 'px}' +
      '.bd .g{height:' + h + 'px;line-height:' + h + 'px}.bd .bb .g{top:' + (-h / 2) + 'px}';
    paintStyle();
  }

  // ------------------------------------------------------------ cells
  function half(cls) { return '<b class="bh ' + cls + '"><b class="g"></b></b>'; }
  function build(cols, rows) {
    V.cols = cols; V.rows = rows; V.cells = []; V.want = []; V.shown = []; V.busy = []; V.queue = [];
    var html = '';
    for (var r = 0; r < rows; r++) {
      html += '<div class="bd-row">';
      for (var c = 0; c < cols; c++) html += '<i class="bc">' + half('bt') + half('bb') + '</i>';
      html += '</div>';
    }
    V.bd.innerHTML = html;
    var list = V.bd.querySelectorAll('.bc');
    for (var i = 0; i < list.length; i++) { V.cells.push(list[i]); V.want.push('0:'); V.shown.push('0:'); V.busy.push(false); }
    measure();
  }
  function setHalf(h, s) {
    var p = s.split(':'), code = +p[0], fg = p[1];
    h.className = h.className.replace(/ (t|f)-\w+/g, '') + (code >= 63 ? ' t-' + code : fg ? ' f-' + fg : '');
    if (h.firstChild) h.firstChild.textContent = code >= 63 ? '' : (GLYPH[code] || '');
  }
  function setCell(i, s) {
    var c = V.cells[i];
    setHalf(c.children[0], s);
    setHalf(c.children[1], s);
    V.shown[i] = s;
  }

  // ------------------------------------------------------------ full screen: no rail, no toasts, all black
  // On while the Board tab is showing and the screen's "Full screen" is on. A long-press shows the rail for 8 s.
  var root = document.documentElement, peekT = null;
  function setFull(on) {
    on = !!on;
    if (!on) { clearTimeout(peekT); peekT = null; root.classList.remove('board-peek'); }
    if (on === V.full) return;
    V.full = on;
    root.classList[on ? 'add' : 'remove']('board-full');
    if (App.fit) App.fit();
    measure();
  }
  function setNight(on) { root.classList[on ? 'add' : 'remove']('board-night'); }
  function wantFull() { return !!(V.el && App.current === 'board' && V.p && V.p.enabled && V.p.full !== false); }
  function peek() {
    root.classList.add('board-peek');
    clearTimeout(peekT);
    peekT = setTimeout(function () { peekT = null; root.classList.remove('board-peek'); }, 8000);
  }

  function flipKind() { return (V.p && V.p.flip_style === 'flat') ? 'flat' : '3d'; }
  function animOn() {
    return V.p && V.p.flip && App.current === 'board' && (App.mode === 'day' || App.mode === 'nightdash')
      && (flipKind() === 'flat' || CAN3D);
  }
  function flipMs() { return Math.max(80, Math.min(600, +(V.p && V.p.flip_ms) || 200)); }
  function flipStagger() { return Math.max(4, Math.min(80, +(V.p && V.p.flip_stagger) || 14)); }
  function flipCap() { return Math.max(1, Math.min(64, +(V.p && V.p.flip_cap) || 16)); }
  function revealPattern() {
    var p = V.p && V.p.reveal_pattern;
    return (p === 'rows' || p === 'row_by_row') ? p : 'ripple';
  }
  function rowOffset() {
    var o = +(V.p && V.p.flip_row_offset);
    if (o >= 1 && o <= 200) return Math.round(o);
    return Math.max(1, Math.round(flipMs() / 5));
  }
  // Optional per-screen cap (2–16). Blank / 0 = today's behaviour (ripple uses speed cap; rows patterns uncapped).
  function tileCap() {
    var n = +(V.p && V.p.flip_at_once);
    if (n >= 2 && n <= 16) return Math.round(n);
    return 0;
  }
  function flipStyle() {
    var ms = flipMs(), half = (ms / 2) / 1000, h = String(half), kind = flipKind();
    var top = kind === 'flat' ? 'bdFlatTop' : 'bdTop', bot = kind === 'flat' ? 'bdFlatBot' : 'bdBot';
    var top2 = kind === 'flat' ? 'bdFlatTop2' : 'bdTop2', bot2 = kind === 'flat' ? 'bdFlatBot2' : 'bdBot2';
    var css = '.bd .ft.run{-webkit-animation:' + top + ' ' + h + 's ease-in both;animation:' + top + ' ' + h + 's ease-in both}' +
      '.bd .fb.run{-webkit-animation:' + bot + ' ' + h + 's ease-out ' + h + 's both;animation:' + bot + ' ' + h + 's ease-out ' + h + 's both}' +
      '.bd .ft.run.alt{-webkit-animation-name:' + top2 + ';animation-name:' + top2 + '}' +
      '.bd .fb.run.alt{-webkit-animation-name:' + bot2 + ';animation-name:' + bot2 + '}';
    if (css === V.flipCss) return;
    V.flipCss = css;
    var s = document.getElementById('board-flip-style');
    if (!s) { s = document.createElement('style'); s.id = 'board-flip-style'; document.head.appendChild(s); }
    s.textContent = css;
  }

  var FPS = { on: false, last: 0, frames: null, cells: 0, speed: '', cap: 0, raf: 0, t0: 0 };
  var revealKey = null;
  function postRevealed(key) {
    if (!key || !D.deviceId) return;
    fetch('/api/board/revealed', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screen: D.deviceId, key: key })
    }).catch(function () {});
  }
  function fpsPost(speed, frames, cells, cap, dur) {
    if (!frames || frames.length < 2) return;
    var f = frames.slice().sort(function (a, b) { return a - b; });
    var sum = 0; for (var i = 0; i < f.length; i++) sum += f[i];
    var avg = sum / f.length, p5 = f[Math.min(f.length - 1, Math.floor(f.length * 0.95))];
    var min = f[f.length - 1], fps = avg > 0 ? 1000 / avg : 0;
    fetch('/api/board/fps', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        screen: D.deviceId, speed: speed, style: flipKind(), pattern: revealPattern(),
        fps: Math.round(fps * 10) / 10, avg_ms: Math.round(avg * 10) / 10,
        p5_ms: Math.round(p5 * 10) / 10, min_ms: Math.round(min * 10) / 10,
        cells: cells == null ? null : cells, cap: cap == null ? null : cap,
        duration_ms: dur > 0 ? Math.round(dur) : null, ui: UI
      })
    }).catch(function () {});
  }
  function revealBusy() { return V.running > 0 || V.queue.length > 0 || Vpending > 0; }
  function fpsTick(t) {
    FPS.raf = 0;
    if (!FPS.on) return;
    if (FPS.last) FPS.frames.push(t - FPS.last);
    FPS.last = t;
    if (revealBusy()) FPS.raf = requestAnimationFrame(fpsTick);
    else fpsDone();
  }
  function fpsStart(n, cap) {
    if (FPS.on || !n) return;
    FPS.on = true; FPS.last = 0; FPS.frames = []; FPS.cells = n;
    FPS.speed = (V.p && V.p.reveal_speed) || 'normal';
    FPS.cap = cap != null ? cap : (tileCap() || flipCap());
    FPS.t0 = Date.now();
    FPS.raf = requestAnimationFrame(fpsTick);
  }
  function fpsDone() {
    if (!FPS.on) return;
    var speed = FPS.speed, frames = FPS.frames, cells = FPS.cells, cap = FPS.cap, key = revealKey;
    var dur = FPS.t0 ? (Date.now() - FPS.t0) : 0;
    FPS.on = false;
    if (FPS.raf) { try { cancelAnimationFrame(FPS.raf); } catch (e) {} FPS.raf = 0; }
    fpsPost(speed, frames, cells, cap, dur);
    if (key && V.p && V.p.card && V.p.card.key === key) postRevealed(key);
    if (V.p && V.p.perf) setTimeout(function () { runPerf(V.p); }, 150);
  }

  var PROBE = { on: false, raf: 0 };
  function runPerf(p) {
    if (!p || !p.perf || PROBE.on) return;
    var kind = p.perf;
    if (kind !== 'idle' && kind !== 'blank') return;
    var tries = 0;
    (function wait() {
      if (kind === 'idle' && (revealBusy() || FPS.on)) {
        if (++tries < 300) return setTimeout(wait, 50);
      }
      if (PROBE.on) return;
      PROBE.on = true;
      if (kind === 'blank' && V.bd) V.bd.style.visibility = 'hidden';
      var frames = [], last = 0, left = 90;
      function tick(t) {
        PROBE.raf = 0;
        if (last) frames.push(t - last);
        last = t;
        if (left-- > 0) { PROBE.raf = requestAnimationFrame(tick); return; }
        PROBE.on = false;
        if (V.bd && V.bd.style) V.bd.style.visibility = '';
        fpsPost(kind, frames, 0, 0, 0);
      }
      PROBE.raf = requestAnimationFrame(tick);
    })();
  }

  // Timer scheduler: create/destroy flap halves; optional pool cap for every pattern.
  var Vpending = 0, waveAt = 0, pumpT = null, schedT = [];
  function clearSched() {
    for (var i = 0; i < schedT.length; i++) clearTimeout(schedT[i]);
    schedT.length = 0;
    Vpending = 0;
  }
  V.running = 0;

  function timerFlip(i) {
    var c = V.cells[i], from = V.shown[i], to = V.want[i], ms = flipMs(), flat = flipKind() === 'flat';
    V.busy[i] = true; V.running++;
    setHalf(c.children[0], to); // top shows new face from the start
    var ft = document.createElement('b'), fb = document.createElement('b');
    ft.className = 'bh bt fl ft run'; ft.innerHTML = '<b class="g"></b>'; setHalf(ft, from);
    fb.className = 'bh bb fl fb run'; fb.innerHTML = '<b class="g"></b>'; setHalf(fb, to);
    if (!flat) {
      ft.style.willChange = 'transform'; fb.style.willChange = 'transform';
      ft.style.webkitTransform = 'translateZ(0)'; ft.style.transform = 'translateZ(0)';
      fb.style.webkitTransform = 'translateZ(0)'; fb.style.transform = 'translateZ(0)';
    }
    c.appendChild(ft); c.appendChild(fb);
    var half = ms / 2;
    setTimeout(function () {
      if (c.children[1]) setHalf(c.children[1], to); // midpoint: static bottom becomes the new face
    }, half);
    setTimeout(function () {
      if (ft.parentNode) c.removeChild(ft);
      if (fb.parentNode) c.removeChild(fb);
      V.shown[i] = to; V.busy[i] = false; V.running--;
      if (V.want[i] !== V.shown[i]) V.queue.push(i);
      timerPump();
    }, ms + 20);
  }
  function timerFinish() {
    if (!V.running && !V.queue.length && !Vpending) fpsDone();
    else if (V.queue.length) timerPump();
  }
  function timerSchedule(i, delay) {
    Vpending++;
    var tid = setTimeout(function () {
      var k = schedT.indexOf(tid);
      if (k >= 0) schedT.splice(k, 1);
      Vpending--;
      if (!animOn()) { if (!V.busy[i]) setCell(i, V.want[i]); timerFinish(); return; }
      if (!V.busy[i] && V.want[i] !== V.shown[i]) timerFlip(i);
      else timerFinish();
    }, delay);
    schedT.push(tid);
  }
  function timerPumpRows() {
    if (!V.cols) { V.queue.length = 0; timerFinish(); return; }
    var off = rowOffset(), now = Date.now();
    if (!waveAt) waveAt = now;
    while (V.queue.length) {
      var i = V.queue.shift();
      if (V.busy[i] || V.want[i] === V.shown[i]) continue;
      timerSchedule(i, Math.max(0, waveAt + (i % V.cols) * off - now));
    }
    timerFinish();
  }
  function timerPumpRowByRow() {
    if (!V.cols) { V.queue.length = 0; timerFinish(); return; }
    var off = rowOffset(), now = Date.now(), cols = V.cols;
    if (!waveAt) waveAt = now;
    var byRow = {}, order = [];
    while (V.queue.length) {
      var i = V.queue.shift();
      if (V.busy[i] || V.want[i] === V.shown[i]) continue;
      var r = Math.floor(i / cols);
      if (!byRow[r]) { byRow[r] = []; order.push(r); }
      byRow[r].push(i);
    }
    order.sort(function (a, b) { return a - b; });
    var rowStart = 0;
    for (var oi = 0; oi < order.length; oi++) {
      var cells = byRow[order[oi]], maxCol = -1;
      for (var ci = 0; ci < cells.length; ci++) {
        var idx = cells[ci], col = idx % cols;
        if (col > maxCol) maxCol = col;
        timerSchedule(idx, Math.max(0, waveAt + rowStart + col * off - now));
      }
      if (maxCol >= 0) rowStart += (maxCol + 1) * off;
    }
    timerFinish();
  }
  // Pool of N slots, stagger between starts; next tile starts when a running one finishes.
  function timerPumpPool(cap, stag) {
    if (pumpT) return;
    (function next() {
      pumpT = null;
      if (!animOn()) { while (V.queue.length) { var j = V.queue.shift(); if (!V.busy[j]) setCell(j, V.want[j]); } fpsDone(); return; }
      if (V.running < cap && V.queue.length) {
        var i = V.queue.shift();
        if (!V.busy[i] && V.want[i] !== V.shown[i]) timerFlip(i);
        pumpT = setTimeout(next, stag);
      } else if (!V.running && !V.queue.length) fpsDone();
    })();
  }
  function timerPump() {
    var pat = revealPattern(), custom = tileCap();
    if (!custom && pat === 'rows') { timerPumpRows(); return; }
    if (!custom && pat === 'row_by_row') { timerPumpRowByRow(); return; }
    var cap = custom || flipCap();
    var stag = (custom && pat !== 'ripple') ? rowOffset() : flipStagger();
    timerPumpPool(cap, stag);
  }

  function orderIndices(indices) {
    var pat = revealPattern(), cols = V.cols || 22, list = indices.slice();
    if (pat === 'rows') list.sort(function (a, b) { return (a % cols) - (b % cols) || a - b; });
    else list.sort(function (a, b) { return a - b; });
    return list;
  }
  function startReveal(indices) {
    if (!indices || !indices.length) return;
    var list = orderIndices(indices), i;
    for (i = 0; i < list.length; i++) if (V.queue.indexOf(list[i]) < 0) V.queue.push(list[i]);
    var pat = revealPattern();
    if (pat === 'rows' || pat === 'row_by_row') waveAt = Date.now();
    var cap = tileCap() || (pat === 'ripple' ? flipCap() : 0);
    fpsStart(list.length, cap || null);
    timerPump();
  }

  function paint(p) {
    V.p = p;
    var box = V.el.querySelector('.bd-wrap');
    if (!p || !p.enabled) {
      setFull(false);
      box.innerHTML = '<div class="bd-off">The Flipboard is off for this screen.<br><small>Parents: Flipboard in the admin page.</small></div>';
      V.bd = null; V.cols = 0; return;
    }
    setFull(wantFull());
    setNight(App.current === 'board' && !!p.night);
    hint();
    if (!V.bd) { box.innerHTML = '<div class="bd"></div>'; V.bd = box.firstChild; V.cols = 0; }
    if (p.cols !== V.cols || p.rows !== V.rows) build(p.cols, p.rows);
    V.bd.className = 'bd font-' + (CAP[p.font] ? p.font : 'solari') + ' flip-' + (p.flip_style === 'flat' ? 'flat' : '3d') + (V.stale ? ' is-stale' : '');
    paintStyle();
    flipStyle();
    var cardKey = p.card && p.card.key;
    if (V.running || Vpending) { V.queue.length = 0; clearSched(); }
    var anim = animOn(), queued = [];
    for (var r = 0, i = 0; r < p.rows; r++) for (var c = 0; c < p.cols; c++, i++) {
      var s = sig(p.cells[r] && p.cells[r][c]);
      V.want[i] = s;
      if (s === V.shown[i] || V.busy[i]) continue;
      if (anim) queued.push(i); else setCell(i, s);
    }
    revealKey = cardKey || null;
    if (anim && queued.length) startReveal(queued);
    else if (!queued.length) {
      if (cardKey) postRevealed(cardKey);
      runPerf(p);
    }
  }

  // ------------------------------------------------------------ data (the frame only talks to the local server)
  var loadT = null, inflight = false;
  function load() {
    clearTimeout(loadT); loadT = null;
    if (inflight) { loadT = setTimeout(load, 300); return; }
    inflight = true;
    fetch('/api/board?screen=' + encodeURIComponent(D.deviceId) + '&flip3d=' + (CAN3D ? 1 : 0) + '&ui=' + UI, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (p) { inflight = false; V.stale = false; if (V.el) paint(p); })
      .catch(function () { inflight = false; V.stale = true; if (V.bd) V.bd.className += ' is-stale'; }); // the last grid stays up
  }
  function soon() { if (!loadT) loadT = setTimeout(load, 150); }
  if (D.es) {
    D.es.addEventListener('change', function (e) {
      var t = ''; try { t = JSON.parse(e.data).topic; } catch (x) {}
      if ((t === 'board' || t === 'board-config') && V.el && App.current === 'board') soon();
    });
    D.es.addEventListener('hello', function () { if (V.el && App.current === 'board') soon(); });
  }
  setInterval(function () { if (V.el && App.current === 'board') load(); }, 60000); // safety net
  window.addEventListener('resize', function () { measure(); });

  // ------------------------------------------------------------ gestures (one finger only)
  // Tap: next card now (a tap on an alert dismisses it for this screen); the server debounces too, and the flips
  // still go at most flip_cap at a time. Long-press (700 ms): the menu for 8 s. Two or more fingers: nothing here,
  // so the kiosk app's two-finger 1.5 s hold works as before. Gestures off (per screen): only the long-press.
  var G = { t: null, x: 0, y: 0, ids: {}, n: 0, long: false, dead: false, last: 0 };
  function gStop() { clearTimeout(G.t); G.t = null; }
  function gDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!G.ids[e.pointerId]) { G.ids[e.pointerId] = 1; G.n++; }
    if (G.n > 1) { gStop(); G.dead = true; return; }
    G.dead = false; G.long = false; G.x = e.clientX; G.y = e.clientY;
    gStop();
    G.t = setTimeout(function () { G.t = null; G.long = true; hintGone(); peek(); }, 700);
  }
  function gMove(e) { if (G.t && Math.abs(e.clientX - G.x) + Math.abs(e.clientY - G.y) > 12) { gStop(); G.dead = true; } }
  function gUp(e) {
    if (!G.ids[e.pointerId]) return;
    delete G.ids[e.pointerId]; G.n = Math.max(0, G.n - 1);
    var pending = !!G.t;
    gStop();
    var isTap = e.type === 'pointerup' && pending && !G.dead && !G.long && G.n === 0;
    if (G.n === 0) G.dead = false;
    if (isTap) { hintGone(); tapNext(); }
  }
  function tapNext() {
    if (!V.p || !V.p.enabled || V.p.gestures === false) return;
    var now = Date.now();
    if (now - G.last < 600) return;
    G.last = now;
    fetch('/api/board/tap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ screen: D.deviceId }) })
      .then(function (r) { return r.json(); })
      .then(function (r) { G.lastAction = r && r.action; if (r && r.board && V.el && App.current === 'board') paint(r.board); })
      .catch(function () {});
  }
  function gestures(el) {
    el.addEventListener('pointerdown', gDown);
    el.addEventListener('pointermove', gMove);
    el.addEventListener('pointerup', gUp);
    el.addEventListener('pointercancel', gUp);
    el.addEventListener('touchstart', function (e) { if (e.touches && e.touches.length > 1) { gStop(); G.dead = true; } }, { passive: true });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); }); // a long-press isn't a right-click here
  }
  // First-run hint (board-hint.js): on up to 3 opens of the Flipboard on this screen, until the first tap or hold here.
  function hint() {
    if (V.hinted || !V.el || App.current !== 'board' || !V.p || !V.p.enabled) return;
    V.hinted = true;
    var txt = V.p.gestures === false ? (V.full ? 'hold for menu' : '') : (V.full ? 'tap for next \u00b7 hold for menu' : 'tap for next');
    if (!txt || !hintShouldShow(window.localStorage, D.deviceId)) return;
    var d = document.createElement('div');
    d.className = 'bd-hint'; d.textContent = txt;
    V.el.appendChild(d); V.hintEl = d;
    setTimeout(function () { if (d.parentNode) d.className += ' is-in'; }, 30);
    setTimeout(function () { hintOut(d); }, 5000);
  }
  function hintOut(d) {
    if (!d || !d.parentNode) return;
    d.className = 'bd-hint';
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 600);
  }
  function hintGone() {
    var store = null;
    try { store = window.localStorage; } catch (e) {}
    if (store) hintDone(store, D.deviceId);
    hintOut(V.hintEl); V.hintEl = null;
  }

  App.register('board', {
    show: function (el) {
      if (!V.el) { V.el = el; el.innerHTML = '<div class="bd-wrap"></div>'; gestures(el); }
      setFull(wantFull());
      measure();
      if (V.p) paint(V.p);
      load();
    },
    resume: function () { setFull(wantFull()); measure(); load(); },
    // app.js idle: the Flipboard never goes back to Today / the slideshow, and in quiet hours it stays (dimmed) unless
    // the screen's "Flipboard is the night screen" is off (then the night clock takes over as before)
    stay: function () { return !!(V.p && V.p.enabled && !(V.p.quiet && !V.p.night)); },
    hide: function () { setFull(false); setNight(false); V.hinted = false; V.queue.length = 0; clearSched(); for (var j = 0; j < V.want.length; j++) if (!V.busy[j] && V.want[j] !== V.shown[j]) setCell(j, V.want[j]); }
  });
  App.board = { can3d: CAN3D, state: V, gesture: G };
})();
