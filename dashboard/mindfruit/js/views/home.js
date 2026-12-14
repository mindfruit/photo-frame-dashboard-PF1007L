// Our changes to upstream's Today view (js/views/home.js), loaded right after it.
// Its photo tile is an App.Slideshow on .h-photo-stage: keep it plain (no per-source frame styles), and when the screen
// has no photos (the slideshow reports null) clear the caption instead of reading a missing photo.
// (A screen without a garage device is covered in mindfruit/js/data.js.)
(function () {
  'use strict';
  var Slideshow = App.Slideshow;
  App.Slideshow = function (el, opts) {
    if (el && el.classList.contains('h-photo-stage')) {
      var onChange = opts.onChange;
      opts.frames = false;
      opts.onChange = function (s) {
        if (s) return onChange(s);
        var cap = el.parentNode.querySelector('.h-photo-cap');
        if (cap) cap.innerHTML = '';
      };
    }
    return new Slideshow(el, opts);
  };
  App.Slideshow.prototype = Slideshow.prototype;
})();
