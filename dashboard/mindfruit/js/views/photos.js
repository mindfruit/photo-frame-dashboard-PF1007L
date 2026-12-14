// Our changes to upstream's Photos view (js/views/photos.js), loaded right after it.
// No "Polaroid" mode (per-source frame styles in admin replace it), and the mode pill + Previous / Favourite / Next
// fade out together after a few seconds so they don't sit on the photo; any tap brings them back
// (mindfruit/css/views/photos.css: .photos.is-calm, where hidden buttons take no taps).
(function () {
  'use strict';
  var view = App.views.photos, show = view.show, resume = view.resume, hide = view.hide, root = null, calmT;
  function wake() {
    var box = root && root.querySelector('.photos');
    if (!box) return;
    box.classList.remove('is-calm');
    clearTimeout(calmT);
    calmT = setTimeout(function () { box.classList.add('is-calm'); }, 4000);
  }
  view.show = function (el) {
    show.apply(this, arguments);
    if (!root) {
      root = el;
      var p = el.querySelector('[data-layout="polaroid"]');
      if (p) p.parentNode.removeChild(p);
      el.addEventListener('pointerdown', wake, true);
    }
    wake();
  };
  view.resume = function () { resume.apply(this, arguments); wake(); };
  view.hide = function () { hide.apply(this, arguments); clearTimeout(calmT); };
})();
