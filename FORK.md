# This fork (mindfruit) of wesbos/photo-frame-dashboard

Upstream: [wesbos/photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) (git remote `upstream`).
Upstream's README is kept as it is; this file holds our notes.

## Layout: our code lives in `dashboard/mindfruit/`

The aim is easy upstream merges: upstream files stay as upstream wrote them, and ours sit beside them.
New files never conflict on merge; edited upstream files can.

| Part | Where | How it plugs in |
| --- | --- | --- |
| Front end | `dashboard/mindfruit/js/main.js`, `dashboard/mindfruit/css/index.css` | `dashboard/mindfruit/vite.config.js` extends upstream's `vite.config.js`, adds the dev proxy to :3030, and rewrites upstream's untouched `index.html` at dev/build time: `/js/main.js` → our `main.js`, our `index.css` added, remote font links dropped (the build fails if any remote URL is left). |
| Our screens | `mindfruit/js/views/` (person, board), `mindfruit/js/device.js`, `sounds.js`, `frame-log.js` | Register themselves; the Flipboard adds its own rail button and section. |
| Changed upstream modules | `mindfruit/js/{data,system,slideshow}.js`, `mindfruit/js/views/{home,calendar,tasks,shopping,photos,control,agents}.js` | Full copies, registered instead of upstream's (their internals are private, so they can't be hooked). Upstream's files are untouched and not loaded. `touchpoints.sh` lists upstream commits to them since the merge base: port what matters by hand. |
| Core shell changes | `mindfruit/js/app.js` | Loaded right after upstream's `js/app.js`; replaces or wraps `App.*` functions (quiet hours/night, colours, idle rules, rail tap vs drag, toasts, board-full fit, no demo clock). |
| CSS changes | `mindfruit/css/base.css`, `mindfruit/css/views/*.css` | Override sheets loaded after all upstream sheets; plus our own sheets (fonts, person, board, paper theme, night). Fonts and paper textures are local files in `mindfruit/css/`. |
| Data server | `dashboard/mindfruit/server/` (own `package.json`) | `node mindfruit/server/index.js`. API, admin page, Flipboard, photo resize cache, frame log. |
| Live data | `dashboard/server/` (gitignored): `data.db`, `.env`, `photos/`, `data/thumbs/`, `data/logs/` | One setting: env `PF_DATA_DIR` (default `dashboard/server`), see `mindfruit/server/paths.js`. `DB_FILE` and `PHOTOS_DIR` still override single paths. |
| Kiosk app | `dashboard/kiosk/src/com/mindfruit/kiosk/` | Upstream's `MainActivity` has 2 hook lines (`Kiosk.install`, `Kiosk.onHold`); `build.sh` compiles the package. |
| Scripts | `dashboard/mindfruit/scripts/` | `touchpoints.sh`, `migrate-host.sh`, LaunchAgent template, `gen-paper-tears.mjs`. |

`dashboard/mindfruit/scripts/touchpoints.sh` lists every upstream file we still change, with line counts, and how far
upstream has moved the modules we replaced. Run it before and after merging upstream.

Commands (from `dashboard/`): `npm run dev` (Vite on :5173 with our config), `npm run build`, `npm run server`,
`npm run dev:all`, `npm --prefix mindfruit/server run test:board`. Kiosk: `cd kiosk && ./build.sh` (JDK 17).

## Hosting / moving to another machine

Run the family dashboard from [`dashboard/`](dashboard) on a always-on Mac (this machine today,
or a Mac mini later). Production is the Node server on port **3030** serving the Vite build —
not the Vite dev server.

### Requirements

- **Node 20** (tested on v20.19). No Docker.
- On Node &lt; 22.5 the optional dependency `better-sqlite3` provides SQLite; on Node ≥ 22.5 the
  server prefers built-in `node:sqlite` and falls back to `better-sqlite3` if needed
  (`dashboard/mindfruit/server/db.js`).
- The data server has its own dependencies (`dashboard/mindfruit/server/package.json`: `better-sqlite3`,
  `sharp`, `node-ical`). After `npm --prefix mindfruit/server ci` on a new machine/arch, rebuild the native module:
  `npm --prefix mindfruit/server rebuild better-sqlite3`.

### Production run (no Vite)

```sh
cd dashboard
npm ci                                            # front end (Vite)
npm --prefix mindfruit/server ci                  # data server
npm --prefix mindfruit/server rebuild better-sqlite3   # needed on a new host / after Node upgrades
npm run build                # vite build --config mindfruit/vite.config.js → dashboard/dist/
PORT=3030 node mindfruit/server/index.js
# or: npm run start          # build then node mindfruit/server/index.js
# or: npm run server         # node mindfruit/server/index.js only (expects dist/ already built)
```

The server listens on `0.0.0.0:${PORT||3030}`, serves `dashboard/dist/` as the static site,
`/admin` as the parent page, `/api/*`, and `/photos/*`. Do **not** run `npm run dev` /
`npm run dev:all` on the hosting machine for day-to-day use — those start Vite on :5173 and
proxy to :3030; frames should hit **:3030** directly.

### What to copy

| Item | Path / how | Notes |
| --- | --- | --- |
| Database | `dashboard/server/data.db` (the data folder, see below) | Stop the server first, then WAL-checkpoint (`PRAGMA wal_checkpoint(TRUNCATE);`) so `-wal`/`-shm` are flushed into `data.db`. Override path with env `DB_FILE` if you use one. |
| Env | `dashboard/server/.env` | Optional. Loaded only for keys not already in the process env. Known keys used here: `CAL_*` (secret iCal URLs imported once), `HOME_ASSISTANT_URL`, `HOME_ASSISTANT_TOKEN`, plus optional `PORT`, `PHOTOS_DIR`, `DB_FILE`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TZ`, `GP_*`. **Never commit `.env`.** |
| Photos | `dashboard/server/photos/` by default | Folder resolution: env `PHOTOS_DIR` (wins) → admin setting `photos_dir` → `server/photos` (`dashboard/mindfruit/server/storage.js`). Copy the folder that is actually in use. |
| Kiosk signing keystore | `~/.android/debug.keystore` | `dashboard/kiosk/build.sh` signs with this path. Copy it only if you want APK upgrades to keep the same signature on the new host; otherwise a fresh debug keystore is fine and you reinstall the APK. |

HA URL + token also live in SQLite settings (`ha_url` / `ha_token`) when configured in Admin.
Google OAuth client id/secret may be in `.env` **or** in settings (`google_client_id` /
`google_client_secret`). Either side is enough as long as one of them is set on the new host.

### LaunchAgent (auto-start on login)

Template: [`dashboard/mindfruit/scripts/com.mindfruit.photoframe.plist.template`](dashboard/mindfruit/scripts/com.mindfruit.photoframe.plist.template)
(it runs `node mindfruit/server/index.js` in `dashboard/`).

1. Copy to `~/Library/LaunchAgents/com.mindfruit.photoframe.plist`.
2. Replace `__WORKING_DIRECTORY__` with the absolute path to `…/dashboard` on the new host,
   and `__NODE__` with `$(which node)` (nvm/Homebrew path).
3. Logs go to `~/Library/Logs/photoframe.out.log` and `photoframe.err.log` (edit in the plist).
4. Load: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mindfruit.photoframe.plist`
   (or `launchctl load` on older macOS). Unload before migrating again.

`KeepAlive` + `RunAtLoad` keep the server up after login/reboot.

### Fixed LAN IP

Give the host a DHCP reservation in eero (or your router) so frames keep a stable
`http://<ip>:3030/` URL. Note the reserved IP before you move hardware.

### Repointing frames

Kiosk saved URL is in the app’s SharedPreferences; compile-time fallback is
`com.mindfruit.kiosk.Kiosk.DEFAULT_URL` (`dashboard/kiosk/src/com/mindfruit/kiosk/Kiosk.java`) (currently a Vite `:5173` URL in source — change it before a
release build if you want a sensible default).

On a frame with ADB:

```sh
adb shell am start -a android.intent.action.VIEW \
  -d 'http://<new-ip>:3030/?device=frameo' \
  -n com.wesbos.homehq/.MainActivity
```

Or use the kiosk two-finger menu → change dashboard URL. Prefer `?device=NAME` so Admin →
Screens keeps the same screen profile.

### Google Photos picker OAuth

`redirectUri()` in `dashboard/mindfruit/server/google-photos.js` is hard-coded as:

`http://localhost:${PORT||3030}/api/google/callback`

So **Connect Google** must be completed in a browser **on the server host** (localhost). If
you change host name or port, update the authorized redirect URI in the Google Cloud OAuth
client to match, and update any saved client id/secret.

### Home Assistant

HA base URL + long-lived token are stored in settings (and/or `.env` as
`HOME_ASSISTANT_URL` / `HOME_ASSISTANT_TOKEN`). Moving the dashboard host does **not** change
the HA URL if HA stays on the same machine/URL. Re-test Admin → Home Assistant after the move.

### Backups

- Copy `data.db` after a checkpoint (or `sqlite3 data.db ".backup backup.db"`).
- Copy the photos directory (thousands of files).
- Keep `.env` somewhere safe offline; it is gitignored.

### Migrate script

[`dashboard/mindfruit/scripts/migrate-host.sh`](dashboard/mindfruit/scripts/migrate-host.sh) stops the local :3030
listener, checkpoints SQLite, and `rsync`s the repo + `data.db` + `.env` + photos to
`user@host` with checksum verify. It never uses `--delete`. Example:

```sh
cd dashboard
./mindfruit/scripts/migrate-host.sh --dry-run you@mac-mini.local
./mindfruit/scripts/migrate-host.sh you@mac-mini.local ~/Projects/photo-frame-dashboard-PF1007L
```

The script also runs, on the remote: `npm ci`, `npm --prefix mindfruit/server ci`, the `better-sqlite3` rebuild and `npm run build`. Then, install the
install the LaunchAgent, reserve the IP, repoint frames, and re-do Google Connect in a local browser if needed.
