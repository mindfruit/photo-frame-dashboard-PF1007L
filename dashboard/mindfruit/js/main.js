// Our entry: index.html is pointed here instead of upstream's /js/main.js (mindfruit/vite.config.js).
// Same order as upstream's main.js, with our modules slotted in. Keep it in step when upstream adds a module.
import './frame-log.js'; // first, so it also sees errors thrown while the other modules load
import '../../js/icons.js';
import '../../js/data.js';
import '../../js/app.js';
import './sounds.js';
import '../../js/system.js';
import '../../js/slideshow.js';
import '../../js/views/home.js';
import '../../js/views/calendar.js';
import '../../js/views/tasks.js';
import '../../js/views/shopping.js';
import '../../js/views/photos.js';
import '../../js/views/control.js';
import '../../js/views/agents.js';
import './views/person.js';
import './views/board.js';
import './device.js';
import '../../js/views/ambient.js';
import '../../js/diag.js';
