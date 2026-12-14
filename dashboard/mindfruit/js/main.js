// Our entry: index.html is pointed here instead of upstream's /js/main.js (mindfruit/vite.config.js).
// Same order as upstream's main.js, with our modules slotted in. Keep it in step when upstream adds a module.
// "overlay on upstream" = upstream's module loads, then ours changes it through App's public functions and the view
// object it registered. "replaces upstream" = our full copy (the changes sit in private code); upstream's file is not
// loaded. scripts/touchpoints.sh lists upstream commits to both kinds: port them into replacements, recheck overlays.
import './frame-log.js'; // first, so it also sees errors thrown while the other modules load
import '../../js/icons.js';
import './data.js'; // replaces upstream js/data.js
import '../../js/app.js';
import './app.js'; // our changes to the core shell, through App's public functions
import './sounds.js';
import './system.js'; // replaces upstream js/system.js
import './slideshow.js'; // replaces upstream js/slideshow.js
import '../../js/views/home.js';
import './views/home.js'; // overlay on upstream js/views/home.js
import '../../js/views/calendar.js';
import './views/calendar.js'; // overlay on upstream js/views/calendar.js
import './views/tasks.js'; // replaces upstream js/views/tasks.js
import './views/shopping.js'; // replaces upstream js/views/shopping.js
import '../../js/views/photos.js';
import './views/photos.js'; // overlay on upstream js/views/photos.js
import './views/control.js'; // replaces upstream js/views/control.js
import '../../js/views/agents.js';
import './views/agents.js'; // overlay on upstream js/views/agents.js
import './views/person.js';
import './views/board.js';
import './device.js';
import '../../js/views/ambient.js';
import '../../js/diag.js';
