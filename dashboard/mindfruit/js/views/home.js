// Our changes to upstream's Today view (js/views/home.js), loaded right after it.
// Its photo tile is an App.Slideshow on .h-photo-stage: keep it plain (no per-source frame styles), and when the screen
// has no photos (the slideshow reports null) clear the caption instead of reading a missing photo.
// The tile is ~470×260 on the 1280×800 stage, so it asks for half-size photos. Ambient and night cover Today without
// hiding the view, so the tile slideshow is stopped then and started again when Today is actually on screen.
// (A screen without a garage device is covered in mindfruit/js/data.js.)
(function () {
  'use strict';
  var Slideshow = App.Slideshow, tile = null;
  App.Slideshow = function (el, opts) {
    if (el && el.classList.contains('h-photo-stage')) {
      var onChange = opts.onChange;
      opts.frames = false;
      opts.size = 'half';
      opts.onChange = function (s) {
        if (s) return onChange(s);
        var cap = el.parentNode.querySelector('.h-photo-cap');
        if (cap) cap.innerHTML = '';
      };
      tile = new Slideshow(el, opts);
      return tile;
    }
    return new Slideshow(el, opts);
  };
  App.Slideshow.prototype = Slideshow.prototype;

  function tileOnScreen() {
    return App.current === 'home' && (App.mode === 'day' || App.mode === 'nightdash');
  }
  function syncTile() {
    if (!tile) return;
    if (tileOnScreen()) tile.start();
    else tile.stop();
  }
  var home = App.views.home, show = home.show, resume = home.resume;
  home.show = function () { show.apply(this, arguments); syncTile(); };
  home.resume = function () { if (resume) resume.apply(this, arguments); syncTile(); };
  App.on('mode', syncTile);
})();
