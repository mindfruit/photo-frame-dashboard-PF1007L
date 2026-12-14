// Our changes to upstream's calendar (js/views/calendar.js), loaded right after it. They are all in its New event sheet,
// reached through App.sheet: "Everyone" works for any number of people, no one picked means everyone, and a new event
// is saved on the server (local-events) and deleted again on Undo.
(function () {
  'use strict';
  var D = window.DATA;
  var sheet = App.sheet;
  App.sheet = function (html, opts) {
    if (opts && opts.onMount && html.indexOf('data-save') > -1 && html.indexOf('data-who="all"') > -1) {
      var onMount = opts.onMount;
      opts.onMount = function (s, close) {
        s.addEventListener('click', function (ev) { addClick(s, ev); }, true); // before upstream's own handler
        return onMount(s, close);
      };
    }
    return sheet(html, opts);
  };

  function people(s) { return App.$$('[data-who]:not([data-who="all"])', s); }
  function on(b) { return b.classList.contains('is-on'); }

  function addClick(s, ev) {
    var t = ev.target.closest('button');
    if (!t) return;
    if (t.dataset.who === 'all' && people(s).every(on)) { // everyone picked: Everyone clears them
      ev.stopPropagation();
      people(s).forEach(function (b) { b.click(); });
    }
    if (t.hasAttribute('data-save')) {
      if (!people(s).some(on)) s.querySelector('[data-who="all"]').click(); // no one picked: everyone
      saveNext(D.events.length);
    }
  }

  // Upstream pushes the event, then shows its "Added …" toast with Undo: save it there, and delete it on Undo.
  function saveNext(n) {
    var toast = App.toast;
    App.toast = function (html, o) {
      App.toast = toast;
      var e = D.events[n];
      if (e && o && o.undo) {
        var saved = D.api('POST', 'local-events', { title: e.title, people: e.people, start: e.start.toISOString(), end: e.end.toISOString() });
        var undo = o.undo;
        o.undo = function () { undo(); saved.then(function (r) { return D.api('DELETE', 'local-events/' + r.id); }); };
      }
      return toast.apply(this, arguments);
    };
  }
})();
