// Our changes to upstream's Agents view (js/views/agents.js), loaded right after it.
// The server reports no agents yet (an empty list): say so instead of an all-zero summary card.
// (Missing fields on a partial agent are filled in mindfruit/js/data.js; an empty plan pill is hidden in our CSS.)
(function () {
  'use strict';
  var D = window.DATA, view = App.views.agents, show = view.show, root = null;
  function empty() {
    if (!root || (D.agents && D.agents.length)) return;
    var grid = root.querySelector('.ag-grid');
    if (grid) grid.innerHTML = '<section class="ag-card"><b>No agents connected yet</b><p class="label">Usage shows up here once agents report in.</p></section>';
  }
  view.show = function (el) {
    show.apply(this, arguments);
    if (!root) { root = el; el.addEventListener('click', empty); } // after upstream's Refresh re-render
    empty();
  };
})();
