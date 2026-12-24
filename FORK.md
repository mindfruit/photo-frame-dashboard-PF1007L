# This fork (mindfruit) of wesbos/photo-frame-dashboard

Upstream: [wesbos/photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) (git remote `upstream`).
Upstream's README is kept as it is; this file holds our notes.

## Layout: our code lives in `dashboard/mindfruit/`

The aim is easy upstream merges: upstream files stay as upstream wrote them, and ours sit beside them.
New files never conflict on merge; edited upstream files can.

| Part | Where | How it plugs in |
| --- | --- | --- |
| Front end | `dashboard/mindfruit/js/main.js`, `dashboard/mindfruit/css/index.css` | `dashboard/mindfruit/vite.config.js` extends upstream's `vite.config.js`, adds the dev proxy to :3030, and rewrites upstream's untouched `index.html` at dev/build time: `/js/main.js` → our `main.js`, our `index.css` added, remote font links dropped, a CSP meta added (the build fails if any remote URL is left). |
| Our screens | `mindfruit/js/views/` (person, board, board-hint), `mindfruit/js/device.js`, `sounds.js`, `frame-log.js` | Register themselves; the Flipboard and the person tabs add their own rail buttons and sections. |
| Replaced upstream modules | `mindfruit/js/{data,slideshow}.js`, `mindfruit/js/views/{tasks,shopping,control}.js` | Full copies, loaded instead of upstream's. Upstream's files are untouched and not loaded, so upstream changes to them don't reach us: port them by hand. See [Replaced and overlaid modules](#2-replaced-and-overlaid-modules). |
| Overlaid upstream modules | `mindfruit/js/{app,system}.js`, `mindfruit/js/views/{home,calendar,photos,agents}.js` | Upstream's file loads, then ours changes it through `App`'s public functions and the view object it registered. Upstream changes do reach us: recheck our overlay against them. |
| CSS changes | `mindfruit/css/base.css`, `mindfruit/css/views/{tasks,photos,control,agents}.css` | Override sheets loaded after all upstream sheets; plus our own sheets (fonts, person, board, paper theme, night). Fonts and paper textures are local files in `mindfruit/css/`. |
| Data server | `dashboard/mindfruit/server/` (own `package.json`) | `node mindfruit/server/index.js`. API, admin page, Flipboard, photo resize cache, frame log. Upstream has no server. |
| Live data | `dashboard/server/` (gitignored except our `server/.gitignore`): `data.db`, `.env`, `photos/`, `data/thumbs/`, `data/logs/` | One setting: env `PF_DATA_DIR` (default `dashboard/server`), see `mindfruit/server/paths.js`. `DB_FILE` and `PHOTOS_DIR` still override single paths. |
| Kiosk app | `dashboard/kiosk/src/com/mindfruit/kiosk/` | Upstream's `MainActivity` has 2 hook lines (`Kiosk.install`, `Kiosk.onHold`); `build.sh` compiles the package. |
| Scripts | `dashboard/mindfruit/scripts/` | `touchpoints.sh`, `migrate-host.sh`, LaunchAgent template, `gen-paper-tears.mjs`. |
| Mock data | `mindfruit/js/data-mock.js` | A copy of upstream's mock `js/data.js`, kept for reference. Nothing loads it. |

`dashboard/mindfruit/scripts/touchpoints.sh` lists every upstream file we still change, with line counts, and how far
upstream has moved the modules we replace or overlay. Run it before and after merging upstream.

Commands (from `dashboard/`): `npm run dev` (Vite on :5173 with our config), `npm run build`, `npm run server`,
`npm run dev:all`, `npm --prefix mindfruit/server run test:board`. Kiosk: `cd kiosk && ./build.sh` (JDK 17), and
upstream's `python3 kiosk/test-lifecycle.py` / `python3 kiosk/test-navigation.py`.

## Upstream merges: touchpoints

Measured on 2026-12-20 at `947bfb3`. The merge base with `upstream/main` is `346b712`, which is also the tip of
`upstream/main` (upstream was merged in `0912718`). So upstream has changed nothing since the merge base yet.
Re-measure with `dashboard/mindfruit/scripts/touchpoints.sh`; the numbers below are only a snapshot.

### 1. Upstream files we still modify

From `touchpoints.sh` (modified or deleted upstream files, merge base → HEAD). No upstream file is deleted or renamed.

| File | +/− | Why we touch it | Conflict resolution |
| --- | --- | --- | --- |
| `dashboard/.gitignore` | +2 −0 | Adds `data.db` and `wisdom_quotes.json` at the end. Our other ignore rules live in `mindfruit/.gitignore` and `server/.gitignore`. | Keep upstream's lines and our two lines. Never commit `wisdom_quotes.json`. |
| `dashboard/package.json` | +7 −3 | `dev` and `build` run `vite --config mindfruit/vite.config.js`; adds `server`, `server:dev`, `dev:all`, `start` for `mindfruit/server`. Upstream's `preview` and `deploy` are kept as upstream wrote them. | Take upstream's dependencies and any new scripts. Keep `--config mindfruit/vite.config.js` on `dev` and `build`, and keep our four server scripts. Note: upstream's `deploy` runs plain `vite build`, which skips our rewrite. |
| `dashboard/kiosk/build.sh` | +1 −1 | The `javac` line also compiles `src/com/mindfruit/kiosk/*.java`. | Take upstream's `aapt2 link` line (target SDK, assets) and keep our `javac` line. This is how `0912718` resolved it: upstream's targetSdk 28 with its assets, plus our `javac` line. `build.ps1` compiles `src` recursively, so it needed no change. |
| `dashboard/kiosk/src/com/wesbos/homehq/MainActivity.java` | +2 −0 | Two hook lines: `Kiosk.install(this)` as the first line of `onCreate` after `super.onCreate(state)`, and `if (Kiosk.onHold(MainActivity.this)) { exitArmed = false; return; }` as the first line of `showControls.run`. | Keep upstream's code and put our two lines back in those spots. `0766c02` moved `onHold` to the top of `run` to stay clear of lines upstream changed there. If upstream renames or restructures `onCreate` or `showControls`, re-place the hooks (see [Kiosk lifecycle callbacks](#3-implicit-touchpoints)). |
| `dashboard/kiosk/AndroidManifest.xml` | +1 −0 | Adds `<category android:name="android.intent.category.HOME" />` to `MainActivity`'s launcher intent filter, so the kiosk can be the frame's Home app. | Keep upstream's manifest and our HOME line. Upstream added its own opt-in `.Home` activity-alias (also HOME, off by default) in the last merge; our line stayed beside it. |
| `dashboard/js/views/photos.js` | +3 −1 | Hidden prebuild calls `show` then `hide`. Start the slideshow only when `App.current === 'photos'`, so a background rebuild does not decode full-size photos. | Keep upstream's view and our `App.current === 'photos'` guard around `V.show.start()`. |

Our files added outside `dashboard/mindfruit/` (new files, so they only conflict if upstream adds the same path):
`FORK.md`, `dashboard/kiosk/src/com/mindfruit/kiosk/{FrameLog,Kiosk,KioskPin}.java`, `dashboard/server/.gitignore`
(ignores everything in the live data folder except itself).

### 2. Replaced and overlaid modules

`mindfruit/js/main.js` marks each module `replaces upstream` or `overlay on upstream`, and `touchpoints.sh` reads those
marks to list upstream commits to each kind since the merge base.

**Replaced: upstream's file is not loaded. Port upstream changes by hand.** Compare upstream's file at the old and
new merge base (`git diff <old-base> upstream/main -- dashboard/js/...`) and apply what matters to our copy.

| Upstream module | Our file | What ours changes (vs upstream's file today) |
| --- | --- | --- |
| `js/data.js` | `mindfruit/js/data.js` (+101 −263) | Real data from our server (`GET /api/state?device=…`) instead of mock data, kept live by SSE (`/api/events`: `change`, `hello`) plus a 5-minute reload. Adds `D.api`, `D.reload`, `D.deviceId`/per-screen settings, per-screen photos, server-reported agents with missing fields filled, and a closed placeholder garage for homes without one. |
| `js/slideshow.js` | `mindfruit/js/slideshow.js` (+156 −28) | Per-source frame styles (polaroid / torn paper), small pictures at most 2×, safe photo dates, better portrait pairing, skips slides that fail to build, a "No photos yet" note instead of demo pictures, frees hidden images on `stop`, `frames: false` option. Slide photos load as blob URLs and are revoked when the slide leaves; full size is the 1280×800 stage (1280×800 / 800×800); hidden blur-fill images are not requested. `App.releaseMemory()` drops off-screen slides. |
| `js/views/tasks.js` | `mindfruit/js/views/tasks.js` (+15 −8) | Lanes come from `D.people` instead of a fixed list; completions and undos are saved on the server; "waiting for OK" state when approvals are on; sounds. |
| `js/views/shopping.js` | `mindfruit/js/views/shopping.js` (+14 −4) | Every add, quantity change, check-off, revive and clear is saved on the server (clear's Undo re-adds the items); tolerates a missing store. |
| `js/views/control.js` | `mindfruit/js/views/control.js` (+163 −295) | Rewritten: shows the Home Assistant entities enabled in admin, grouped by area, with a parent PIN for locks, garage doors and alarms. Stubs `App.setDevice`, `App.openGarageSheet` and `App.cameraSheet`, which upstream's `system.js` calls. |

**Overlaid: upstream's file loads, then ours changes it. Upstream changes reach us; recheck our overlay.**
Look at upstream's diff for the module and check that the `App` functions, view methods, DOM classes and markup our
overlay relies on still exist and behave the same. Example from the last merge: upstream's 16:9 fit (`e633b00`) changed
how the stage is sized, and `947bfb3` reworked our board-full fit in `mindfruit/js/app.js` to match.

| Upstream module | Our file | What our overlay changes | Relies on |
| --- | --- | --- | --- |
| `js/app.js` | `mindfruit/js/app.js` | Quiet hours / night from admin settings; quiet hours also take over from ambient after 30 s idle; person colours for paper and night (`pstyle`, `avatar`); °F weather threshold; toast at top and a one-time demo tip; night ends by itself (`checkNight`, `nightBy`); our idle rules (`App.idle` set to never, thresholds in `App.idleAt`, `stay()`, `homeTab`); board-full fit; rail tap vs drag; no demo clock. | `App.isQuiet/isNight/pstyle/avatar/weatherNow/toast/setMode/resetIdle/go/start/setTime`, `App.idle`, the `second`/`minute`/`data` events, `#rail`, `#stage`, `#toasts`, `#takeover`, the demo-tip text, upstream's rail `pointerdown` calling `App.go`. |
| `js/system.js` | `mindfruit/js/system.js` | `App.img` returns only local `/photos/…` paths; the demo doorbell without its remote (picsum) picture; demo "Idle: fast" drives `App.idleAt`. | `App.img`, `App.doorbell`, `App.openDemo`, `App.closeTakeover`, `#demo [data-fastidle]`, `#takeover`. It copies upstream's private `takeover()`. |
| `js/views/home.js` | `mindfruit/js/views/home.js` | The Today photo tile stays plain (`frames: false`), and its caption is cleared when there are no photos. | Wraps the `App.Slideshow` constructor and checks `el.classList.contains('h-photo-stage')`; `.h-photo-cap`. |
| `js/views/calendar.js` | `mindfruit/js/views/calendar.js` | New event sheet: "Everyone" works for any number of people, no one picked means everyone, the event is saved on the server (`local-events`) and deleted on Undo. | Wraps `App.sheet` and detects the sheet by `data-save` and `data-who="all"` in its HTML; wraps `App.toast` once to catch the "Added …" toast with Undo. |
| `js/views/photos.js` | `mindfruit/js/views/photos.js` | Removes the Polaroid mode button; mode pill and Previous / Favourite / Next fade after 4 s (`.is-calm`). | Wraps `App.views.photos` `show`/`resume`/`hide`; `[data-layout="polaroid"]`, `.photos`. Upstream `js/views/photos.js` also starts the slideshow only when `App.current === 'photos'`, so hidden prebuild does not decode photos. |
| `js/views/agents.js` | `mindfruit/js/views/agents.js` | "No agents connected yet" instead of an all-zero summary when the server reports no agents. | Wraps `App.views.agents.show`; `.ag-grid`. |

### 3. Implicit touchpoints

These don't show up as changes to upstream files, so `touchpoints.sh`'s first table won't list them.

- **Hooks on `App`'s public functions and view objects.** Listed in the overlay table above. They depend on upstream
  keeping those names and calling them the same way. If upstream renames one, our wrapper silently stops applying, or
  throws. After a merge, open each view and try the features in the "What our overlay changes" column.
- **Our entry and module order (`mindfruit/js/main.js`).** It copies upstream's `js/main.js` order and slots our
  modules in. If upstream adds, removes or reorders a module in `js/main.js`, make the same change in ours. A new
  upstream module is otherwise never loaded. Compare with `git diff <old-base> upstream/main -- dashboard/js/main.js`.
- **Vite `index.html` rewrite (`mindfruit/vite.config.js`).** `index.html` is upstream's, untouched. The
  `mindfruit-html` plugin runs before Vite's own HTML handling and:
  1. removes `<link>` tags pointing at `fonts.googleapis.com` / `fonts.gstatic.com`;
  2. replaces `<script type="module" src="/js/main.js"></script>` with our `/mindfruit/js/main.js`;
  3. inserts `<link rel="stylesheet" href="/mindfruit/css/index.css">` before `</head>`;
  4. inserts a CSP meta (`img-src 'self' data: blob:`) after `<head>`;
  5. fails if any `src`/`href` still points at a remote URL.

  Steps 2–4 use an exact-match helper that throws `mindfruit-html: expected exactly one <text> in index.html` unless
  the text appears exactly once. So if upstream changes the script tag, `</head>` or `<head>`, or adds another one,
  `npm run dev` and `npm run build` fail loudly. Step 1 matches loosely: if upstream writes its font links differently,
  they stay and step 5 fails with `mindfruit-html: remote URL left in index.html`. A new remote script or stylesheet
  fails the same way. Fix by updating the plugin's strings, not by editing `index.html`.
- **Our screens mount their own DOM.** The Flipboard (`mindfruit/js/views/board.js`) inserts its rail button before
  `#railClock` and its section before `#banners`; the person tabs (`views/person.js`) insert buttons before
  `[data-go="control"]` and add sections to `.views`. If upstream renames or removes these elements, those tabs
  disappear or throw.
- **CSS override order.** `mindfruit/css/index.css` is linked after all of upstream's stylesheets, and its
  `@import`s load our fonts, then our overrides of upstream sheets (`base`, `tasks`, `photos`, `control`, `agents`),
  then our own sheets (person, board, paper theme, night). Our rules win only by coming later at equal specificity.
  If upstream adds a stylesheet that loads after ours, raises specificity, or restyles something we
  override, recheck. In the current build (`dashboard/dist/assets/*.css`) our rules all come after upstream's.
  Upstream stylesheets we override: `css/base.css` (stage rows, rail scroll, view scrolling, toast at top, night
  filter off, kid-lock) and `css/views/{tasks,photos,control,agents}.css`.
- **Kiosk APK is separate from the site.** `git pull` and `npm run build` do not update the installed app.
  After any change under `dashboard/kiosk/`, rebuild `dashboard/kiosk/build/homehq.apk` and `adb install -r`.
  Keep the same signing keystore (`~/.android/debug.keystore`) or the update will not install over the current app.
  Fork memory handling in `Kiosk.java`, which a site-only deploy will miss:
  - `66660e2`: on `TRIM_MEMORY_RUNNING_LOW` or worse, and on `onLowMemory`, call `App.releaseMemory()` and
    `web.clearCache(false)`. On critical trim / `onLowMemory`, reload the dashboard at most every 15 min, and not
    in the first 15 min after start. `TRIM_MEMORY_UI_HIDDEN` is not treated as critical.
  - `43b7802`: the same `releaseMemory` + RAM cache clear also runs every 30 min, logged as trim level `cache`.
    Overnight the process can grow while Android still reports plenty of free RAM, so trim never fires.
  The frame has not been confirmed to have either of those APKs installed.
- **Kiosk lifecycle callbacks.** `Kiosk.install` registers activity lifecycle callbacks, component callbacks
  (`onTrimMemory` / `onLowMemory`) and, once started, its own `WebChromeClient`. It assumes
  `MainActivity` has set its `WebView` as the content view, so its first child is that `WebView` (`findViewById(android.R.id.content).getChildAt(0)`);
  if that isn't a `WebView`, it quietly skips learning the device id. It also shares upstream's saved-URL storage
  (SharedPreferences `kiosk`, key `url`) and saves URLs opened by VIEW intent, which upstream's `urlFrom` shows
  but doesn't save. If upstream changes the layout, the WebView setup, its own `WebChromeClient`/`WebViewClient`, or
  the saved-URL logic, recheck `Kiosk.java`. Upstream's `kiosk/test-lifecycle.py` copies methods out of
  `MainActivity.java` by marker text; if upstream adds `onCreate` or `showControls` to that list, the extracted
  code would call `Kiosk`.
- **Data paths (`mindfruit/server/paths.js`).** Code is in `dashboard/mindfruit/server/`; data is
  `PF_DATA_DIR` or `dashboard/server/`: `data.db` (`DB_FILE` wins), `.env`, `photos/` (`PHOTOS_DIR` or the admin
  setting wins), `data/thumbs/`, `data/logs/frames.jsonl`. The static site is `dashboard/dist/`. None of this
  touches upstream files, but keep `dashboard/server/.gitignore` so live data is never committed.
- **Build targets.** Upstream's `vite.config.js` sets `chrome106` / `cssTarget: chrome61` for the old WebView; our
  config extends it. If upstream changes those targets, check the result on the frame.
- **Local only.** The frame makes no remote requests. Upstream code that loads remote images (for example
  `js/system.js`'s picsum helper) must stay covered by our overlays or replacements.

### 4. Upstream-merge procedure

Work in a separate worktree or branch, never in the live checkout while the frame server runs from it.

```sh
git fetch upstream                                   # updates upstream/* only
git log --oneline HEAD..upstream/main                # what's new upstream
dashboard/mindfruit/scripts/touchpoints.sh           # BEFORE: our touched files, and upstream changes to replaced/overlaid modules
OLD_BASE=$(git merge-base HEAD upstream/main)
git diff --stat $OLD_BASE upstream/main -- dashboard/js/main.js dashboard/index.html dashboard/vite.config.js

git merge upstream/main                              # resolve conflicts using the table in section 1
dashboard/mindfruit/scripts/touchpoints.sh           # AFTER: same touched files? new upstream changes to port or recheck?

# Port upstream changes to replaced modules; recheck overlays (section 2) and implicit touchpoints (section 3).
cd dashboard
npm ci                                               # if upstream changed dependencies
npm run build                                        # fails if the index.html rewrite no longer matches
npm --prefix mindfruit/server run test:board         # throwaway database, fake network
python3 kiosk/test-lifecycle.py && python3 kiosk/test-navigation.py
```

Then check the views on the dev server on :5173, from this folder:

```sh
cd dashboard
npm run dev                                          # Vite on :5173, forwards /api, /admin and /photos to :3030
```

Open `http://localhost:5173/` and go through Today, Calendar (New event sheet: Everyone, save, Undo), Chores,
Shopping, Photos (controls fade, no Polaroid mode), Home, Agents, the person tabs and the Flipboard (full screen on a
4:3 window), plus night / quiet hours and the rail drag. Check the browser console for errors and that no request goes
to a remote host. Don't point a frame at the test server, restart :3030, or commit or push without the user's word.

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

The script also runs, on the remote: `npm ci`, `npm --prefix mindfruit/server ci`, the `better-sqlite3` rebuild and `npm run build`. Then install the
LaunchAgent, reserve the IP, repoint frames, and re-do Google Connect in a local browser if needed.
