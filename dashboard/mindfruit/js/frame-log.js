// Frame diagnostics, always on: boot / error / hb events to this server's /api/frame-log, so a frame that dies
// (Android 6 kills the whole kiosk app on out-of-memory, silently) leaves a trail. Plain ES5, loaded before the app.
// window.frameLog(kind, data) is also what the kiosk app can call through evaluateJavascript.
(function () {
  'use strict';
  var HB_MS = 5 * 60 * 1000, ERR_MAX = 10, ERR_WINDOW = 60 * 1000;
  var t0 = Date.now(), errs = [];

  function device() { // same rule as mindfruit/js/data.js: ?device= wins, else the id kept in localStorage
    var q = /[?&]device=([\w.-]+)/.exec(location.search);
    if (q) return q[1];
    try { return localStorage.getItem('deviceId') || 'unknown'; } catch (e) { return 'unknown'; }
  }
  function get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function put(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  function send(kind, data) {
    var o = { kind: kind, device: device(), at: new Date().toISOString(), up: Math.round((Date.now() - t0) / 1000) };
    for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) o[k] = data[k];
    var body = JSON.stringify(o);
    try { if (navigator.sendBeacon && navigator.sendBeacon('/api/frame-log', body)) return; } catch (e) {}
    try { fetch('/api/frame-log', { method: 'POST', body: body, keepalive: true }).catch(function () {}); } catch (e) {}
  }
  window.frameLog = function (kind, data) { send(String(kind), data || {}); };

  function mb(n) { return Math.round(n / 1048576); }
  function hb() {
    var m = performance && performance.memory, d = { up: Math.round((Date.now() - t0) / 1000) };
    if (m) { d.usedMB = mb(m.usedJSHeapSize); d.totalMB = mb(m.totalJSHeapSize); d.limitMB = mb(m.jsHeapSizeLimit); }
    d.view = (window.App && App.current) || '';
    d.mode = (window.App && App.mode) || '';
    d.imgs = document.getElementsByTagName('img').length;
    d.slides = document.querySelectorAll('.slide').length;
    put('frameLog.hb', { t: new Date().toISOString(), start: t0, up: d.up, usedMB: d.usedMB });
    send('hb', d);
  }

  function err(d) {
    var now = Date.now();
    while (errs.length && now - errs[0] > ERR_WINDOW) errs.shift();
    if (errs.length >= ERR_MAX) return;
    errs.push(now);
    send('error', d);
  }
  window.addEventListener('error', function (e) {
    if (e.target && e.target !== window) return; // failed <img>/<script> loads bubble here too; not script errors
    err({ msg: String(e.message || ''), src: String(e.filename || ''), line: e.lineno || 0, col: e.colno || 0,
      stack: e.error && e.error.stack ? String(e.error.stack).slice(0, 300) : '' });
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    err({ msg: 'unhandledrejection: ' + String(r && r.message || r), stack: r && r.stack ? String(r.stack).slice(0, 300) : '' });
  });

  // boot: how many loads so far (many = reloads or app restarts) and how long the last session lived
  var n = (+get('frameLog.boots') || 0) + 1, last = get('frameLog.hb');
  put('frameLog.boots', n);
  var boot = { boots: n, ua: navigator.userAgent.slice(0, 200) };
  // prevClean = the page was unloaded normally (reload / navigation); missing = the app was killed or crashed
  if (last) { boot.prevLastHb = last.t; boot.prevUptime = last.up; boot.prevUsedMB = last.usedMB; boot.prevClean = !!last.clean; }
  put('frameLog.hb', { t: new Date().toISOString(), start: t0, up: 0 }); // this session's marker until its first hb
  window.addEventListener('pagehide', function () {
    var h = get('frameLog.hb') || {};
    h.up = Math.round((Date.now() - t0) / 1000); h.clean = true;
    put('frameLog.hb', h);
  });
  // after load, so a first-ever boot already has the deviceId mindfruit/js/data.js picks
  window.addEventListener('load', function () { setTimeout(function () { send('boot', boot); }, 0); });
  setInterval(hb, HB_MS);
  window.frameLog.hb = hb; // send one now (the kiosk app or a test can call it)
})();
