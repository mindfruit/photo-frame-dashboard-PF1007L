// Our changes to upstream's core shell (js/app.js), applied right after it loads and before any view.
// Everything goes through App's public surface: replaced helpers, wrapped functions, and our own listeners.
(function () {
  'use strict';
  var D = window.DATA, $ = App.$;

  // ------------------------------------------------------------ quiet hours / night
  // Quiet hours come from the parent page (Settings); default 10 PM – 6 AM.
  App.isQuiet = function () {
    var q = (window.DATA && window.DATA.quiet) || {};
    if (!q.start || !q.end) return false;
    var n = App.now(), m = n.getHours() * 60 + n.getMinutes();
    var s = +q.start.slice(0, 2) * 60 + +q.start.slice(3), e = +q.end.slice(0, 2) * 60 + +q.end.slice(3);
    return s > e ? (m >= s || m < e) : (m >= s && m < e);
  };
  App.isNight = function () {
    var q = (window.DATA && window.DATA.quiet) || {};
    if (q.start && q.end) return App.isQuiet();
    var h = App.now().getHours(); return h >= 22 || h < 6;
  };

  // ------------------------------------------------------------ person colours
  // WCAG contrast of two #rrggbb colours
  function lum(hex) {
    var n = parseInt(String(hex).replace('#', ''), 16) || 0;
    return [n >> 16 & 255, n >> 8 & 255, n & 255].map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); })
      .reduce(function (s, v, i) { return s + v * [0.2126, 0.7152, 0.0722][i]; }, 0);
  }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  App.contrast = contrast;
  var paperInk = {}, nightC = {};
  // The person colour for the Dim night dashboard (css/night.css): mixed into the night background (#15110D) as far as
  // the night ink (#C2A780) still reads on it at 4.6:1 (fills), and halfway to the ink for text on the dark page.
  function hex(c) { return '#' + c.map(function (v) { v = Math.round(v); return (v < 16 ? '0' : '') + v.toString(16); }).join(''); }
  function nightOf(c) {
    if (nightC[c]) return nightC[c];
    var bg = [21, 17, 13], ink = [194, 167, 128], m = /^#([0-9a-f]{6})$/i.exec(c);
    if (!m || lum(c) < 0.03) return (nightC[c] = { c: '#3A2E22', t: '#C2A780' }); // ink-like colours (Family) = the night "selected" fill
    var rgb = [0, 2, 4].map(function (i) { return parseInt(m[1].substr(i, 2), 16); }), mix = function (a, b, k) { return hex(a.map(function (v, i) { return v * k + b[i] * (1 - k); })); };
    var k = 0.5; while (k > 0.15 && contrast(mix(rgb, bg, k), '#C2A780') < 4.6) k -= 0.05;
    return (nightC[c] = { c: mix(rgb, bg, k), t: mix(rgb, ink, 0.5) });
  }
  App.pstyle = function (p) {
    if (typeof p === 'string') p = App.person(p);
    // --c-ink-p: the paper theme's text on the person colour, paper ink or white, whichever reads better (css/themes/paper.css)
    var c = p.color, pi = paperInk[c] || (paperInk[c] = /^#[0-9a-f]{6}$/i.test(c) && contrast(c, '#2B2118') >= contrast(c, '#FFFFFF') ? '#2B2118' : '#FFFFFF'), n = nightOf(c);
    return '--c:' + c + ';--c-rgb:' + p.rgb + ';--c-ink:' + p.ink + ';--c-ink-p:' + pi + ';--c-n:' + n.c + ';--c-nt:' + n.t;
  };
  App.avatar = function (p, size, cls) {
    if (typeof p === 'string') p = App.person(p);
    size = size || 48;
    return '<span class="avatar ' + (cls || '') + '" style="' + App.pstyle(p) + ';width:' + size + 'px;height:' + size + 'px;font-size:' + Math.round(size * 0.46) + 'px">' + (p.id === 'family' ? '★' : (p.name || '?')[0]) + '</span>';
  };

  // ------------------------------------------------------------ weather (upstream's, with a °F "cool" threshold)
  App.weatherNow = function () {
    var W = D.weather, h = App.now().getHours();
    var rainAt = -1;
    for (var i = h; i < 24; i++) if (W.p[i] >= 50) { rainAt = i; break; }
    var summary, advice;
    if (rainAt === h) {
      var stop = h; while (stop < 24 && W.p[stop] >= 50) stop++;
      summary = 'Rain until ' + App.fmt.hour(new Date(2000, 0, 1, stop));
      advice = 'Umbrella weather';
    } else if (rainAt > -1) {
      summary = 'Rain from ' + App.fmt.hour(new Date(2000, 0, 1, rainAt));
      var soccer = App.timedOn(App.now()).filter(function (e) { return /soccer/i.test(e.title) && e.start > App.now(); })[0];
      advice = soccer ? 'Pack a rain jacket for soccer' : 'Grab a rain jacket';
    } else {
      var cool = W.t[h] < (W.unit === 'C' ? 12 : 54);
      summary = cool ? 'Clear and cool' : 'Dry all day';
      advice = cool ? 'Jacket weather' : 'Light layers';
    }
    var labels = { sun: 'Sunny', moon: 'Clear', partly: 'Partly cloudy', cloud: 'Overcast', rain: 'Rain' };
    return { temp: W.t[h], cond: W.c[h], label: labels[W.c[h]], hi: W.hi, lo: W.lo, summary: summary, advice: advice, hour: h };
  };

  // ------------------------------------------------------------ toasts
  // opts.top: show it at the top of the screen (doesn't cover the content).
  // Upstream's demo-controls tip (App.start) shows once per device (localStorage), at the top.
  var TIP = 'Tip: press and hold the <b>clock</b> in the sidebar for demo controls';
  var toast = App.toast;
  App.toast = function (html, opts) {
    opts = opts || {};
    if (html === TIP) {
      try { if (localStorage.getItem('pf.tipSeen')) return; localStorage.setItem('pf.tipSeen', '1'); } catch (e) {}
      opts.top = true;
    }
    toast(html, opts);
    $('#toasts').classList.toggle('is-top', !!opts.top);
  };

  // ------------------------------------------------------------ modes
  var setMode = App.setMode;
  App.setMode = function (m) {
    if (m === 'day' || m === 'ambient') App.nightBy = null; // night <-> nightdash keeps the reason it went dark
    setMode(m);
  };
  // The night clock (and the night dashboard) end on their own: at the end of quiet hours, or as soon as the parent
  // clears or moves them in admin (checked every minute and on every state update, incl. SSE). Quiet-hours night ends
  // when quiet hours no longer cover now; the no-quiet-hours idle night (10 PM–6 AM) at 6 AM, or when quiet hours
  // that don't cover now get set. A night clock opened by hand (demo / keyboard 'n') isn't touched.
  App.checkNight = function () {
    if ((App.mode !== 'night' && App.mode !== 'nightdash') || !App.nightBy) return;
    if (App.nightBy === 'quiet' ? App.isQuiet() : App.isNight()) return;
    App.closeSheet(); App.go(App.homeTab || 'home'); App.setMode('day'); App.resetIdle();
  };
  App.on('minute', function () { App.checkNight(); });
  App.on('data', function () { App.checkNight(); });

  // ------------------------------------------------------------ idle
  // Upstream's day-mode idle rules are switched off (App.idle = never) and ours run on the 'second' tick instead, with
  // App.idleAt as the thresholds; upstream keeps its nightdash -> night rule. Ours add: a view with stay() keeps the
  // screen (the Flipboard), quiet hours go dark after 30 s, the per-screen start tab (App.homeTab), and App.nightBy.
  App.idle = { home: Infinity, ambient: Infinity };
  App.idleAt = { home: 60, ambient: 120 };
  var idleSec = 0, resetIdle = App.resetIdle;
  App.resetIdle = function () { idleSec = 0; resetIdle(); };
  App.on('second', function () {
    idleSec++;
    var blocked = $('#takeover').classList.contains('is-open');
    if (blocked) return;
    var cur = App.views[App.current], home = App.homeTab || 'home';
    // Quiet hours also take over from ambient: otherwise the photo slideshow keeps running all night.
    if (App.mode === 'ambient' && idleSec >= 30 && App.isQuiet()) { App.closeSheet(); App.go(home); App.setMode('night'); App.nightBy = 'quiet'; return; }
    if (App.mode !== 'day') return;
    if (cur && cur.stay && cur.stay()) return;
    if (idleSec >= 30 && App.isQuiet()) { App.closeSheet(); App.go(home); App.setMode('night'); App.nightBy = 'quiet'; return; }
    if (idleSec === App.idleAt.home && App.current !== home) { App.closeSheet(); App.go(home); }
    if (idleSec >= App.idleAt.ambient) {
      App.closeSheet();
      App.go(home);
      var dark = App.isNight();
      App.setMode(dark ? 'night' : 'ambient');
      if (dark) App.nightBy = App.isQuiet() ? 'quiet' : 'hours';
    }
  });

  // ------------------------------------------------------------ stage scaling
  // Upstream's fit() scales the 800-tall stage and widens it to the screen's aspect (--stage-w, min 1280).
  // Full-screen Board (html.board-full) also grows it taller on screens narrower than 16:10 (e.g. 4:3), so the board
  // fills the whole screen instead of letterboxing. Runs after upstream's fit() on every resize, and on demand
  // (App.fit) when the board toggles.
  function fit() {
    var st = $('#stage').style, h = 800;
    if (document.documentElement.classList.contains('board-full')) h = Math.max(800, Math.round(1280 * window.innerHeight / window.innerWidth));
    st.height = h === 800 ? '' : h + 'px';
    st.marginTop = h === 800 ? '' : -h / 2 + 'px';
  }
  App.fit = fit;

  // ------------------------------------------------------------ rail: tap vs drag
  // Upstream switches tabs on pointerdown. Ours: a tab switches on release only if the finger moved < 10px and the rail
  // didn't scroll, so an overfull rail can be dragged; a touch scroll fires pointercancel (no switch). Upstream's
  // pointerdown switch is ignored (App.go during that same event); keyboard "clicks" (detail === 0) still work upstream.
  var press = null, downEv = null, go = App.go;
  App.go = function () { if (downEv && window.event === downEv) return; return go.apply(this, arguments); };
  function rail() {
    var r = $('#rail');
    document.addEventListener('pointerdown', function (e) {
      var b = e.target.closest && e.target.closest('#rail [data-go]');
      downEv = b ? e : null;
      press = b && e.button === 0 ? { b: b, x: e.clientX, y: e.clientY, top: r.scrollTop, id: e.pointerId } : null;
    }, true);
    r.addEventListener('pointermove', function (e) {
      if (press && press.id === e.pointerId && Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) >= 10) press = null;
    });
    r.addEventListener('pointercancel', function () { press = null; });
    r.addEventListener('scroll', function () { if (press && r.scrollTop !== press.top) press = null; });
    r.addEventListener('pointerup', function (e) {
      var p = press; press = null;
      if (!p || p.id !== e.pointerId || r.scrollTop !== p.top) return;
      var b = e.target.closest('[data-go]');
      if (b === p.b) App.go(b.dataset.go);
    });
  }

  // ------------------------------------------------------------ boot
  // No demo time: upstream's start sets a demo clock (15:18); the frame always shows the real time.
  var start = App.start;
  App.start = function () {
    var setTime = App.setTime;
    App.setTime = function () {};
    try { start(); } finally { App.setTime = setTime; }
    fit();
    window.addEventListener('resize', fit);
    rail();
  };
})();
