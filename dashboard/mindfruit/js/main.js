// Our entry: index.html is pointed here instead of /js/main.js (mindfruit/vite.config.js).
// The frame logger goes first so it also sees errors thrown while the other modules load.
import './frame-log.js';
import '../../js/main.js';
