// Where the server's code and live data are. The code lives in dashboard/mindfruit/server/; the data stays in
// dashboard/server/ (where the server used to run from), or in env PF_DATA_DIR:
//   <data>/data.db (env DB_FILE wins), <data>/.env, <data>/photos/ (env PHOTOS_DIR / admin setting win),
//   <data>/data/thumbs/, <data>/data/logs/.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.resolve(HERE, '..', '..'); // dashboard/
export const DATA = path.resolve(process.env.PF_DATA_DIR || path.join(APP, 'server'));
export const DIST = path.join(APP, 'dist');
