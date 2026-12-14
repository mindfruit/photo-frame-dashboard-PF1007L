// Our changes to upstream's alerts + demo drawer (js/system.js), loaded right after it.
(function () {
  'use strict';
  // Local-only pictures: always from our own server (a /photos/... path); anything else is '' and gets no <img>.
  App.img = function (seed, w, h) {
    seed = String(seed || '');
    if (seed.charAt(0) !== '/' || seed.charAt(1) === '/') return '';
    w = Math.round(+w); h = Math.round(+h);
    if (w > 0 && h > 0) seed += '?w=' + w + '&h=' + h;
    return seed;
  };

  // The demo doorbell: upstream's copy minus its camera picture, which comes from a remote image host through a private
  // helper (no way to drop it from outside before the browser requests it). takeover() is upstream's, private there.
  function takeover(html, cls) {
    var el = App.$('#takeover');
    el.className = 'takeover ' + (cls || '');
    el.innerHTML = html;
    el.classList.add('is-open');
    App.closeSheet();
    if (App.mode !== 'day') App.setMode('day');
    return el;
  }
  var closeTakeover = App.closeTakeover;
  var doorbellTimer;
  App.doorbell = function () {
    var now = App.now();
    var el = takeover(
      '<div class="tk-cam"><span class="tk-live"><i></i>LIVE · Front Porch</span></div>' +
      '<div class="tk-door">' +
      '  <div class="label label--light">' + App.icon('bell', 20) + ' Doorbell · ' + App.fmt.time(now) + '</div>' +
      '  <h1 class="serif tk-title">Someone’s at<br>the front door</h1>' +
      '  <div class="tk-actions">' +
      '    <button class="tk-btn" data-talk>' + App.icon('mic', 30) + '<span>Talk</span></button>' +
      '    <button class="tk-btn tk-btn--hold" data-unlock>' + App.icon('unlock', 30) + '<span>Hold to unlock</span></button>' +
      '    <button class="tk-btn tk-btn--solid" data-dismiss>' + App.icon('x', 30) + '<span>Dismiss</span></button>' +
      '  </div>' +
      '</div>', 'takeover--door');
    el.querySelector('[data-dismiss]').onclick = function () { clearTimeout(doorbellTimer); closeTakeover(); };
    el.querySelector('[data-talk]').onclick = function () {
      this.classList.toggle('is-on');
      this.querySelector('span').textContent = this.classList.contains('is-on') ? 'Talking…' : 'Talk';
    };
    var u = el.querySelector('[data-unlock]');
    App.hold(u, 1000, {
      done: function () {
        App.setDevice('e-door', { locked: false });
        u.classList.add('is-on');
        u.querySelector('span').textContent = 'Unlocked';
        App.toast('Front door unlocked · relocks in 2 min', { icon: 'unlock' });
      },
      cancel: function () { App.toast('Keep holding to unlock', { ms: 2000, icon: 'lock' }); }
    });
    clearTimeout(doorbellTimer);
    doorbellTimer = setTimeout(closeTakeover, 45000);
  };


  // Demo drawer "Idle: fast": our idle rules read App.idleAt (mindfruit/js/app.js), not upstream's App.idle.
  var openDemo = App.openDemo;
  App.openDemo = function () {
    openDemo.apply(this, arguments);
    var b = App.$('#demo [data-fastidle]');
    if (b) b.textContent = App.idleAt.home < 60 ? 'Idle: fast ✓' : 'Idle: fast';
  };
  App.$('#demo').addEventListener('click', function (e) {
    if (!e.target.closest('[data-fastidle]')) return;
    e.stopPropagation(); // instead of upstream's handler
    var fast = App.idleAt.home >= 60;
    App.idleAt.home = fast ? 8 : 60;
    App.idleAt.ambient = fast ? 15 : 120;
    App.openDemo();
  }, true);
})();
