# Jowla Map — Optimize Nearby Route Plan

## Goal
Reduce the time spent clicking around the app: find a marker, open it in the nav app, fill the visit details, find the next marker.
Optimize generates an ordered route of nearby unvisited stops (~1 hour, walking in dense clusters), and Visit → Next collapses logging and advancing into one tap, all within the Google Maps free tier.

## Current baseline
- Map lives at `https://dailyfikr.github.io/` (and variants such as `map.html`).
- Addresses are loaded from a Google Sheet and shown as markers.
- Clicking a marker opens a single-destination Google Maps link.
- Typical session: ~10 stops.
- Visit time: 1 min if no answer, 3–5 min if someone is home → planning average of **3 minutes** per stop.

## Free-tier notes
- One Directions request with `optimize:true` counts as Directions Advanced.
- Free cap for that SKU is ~5,000 requests/month.
- At a few optimizations per day the usage stays well under the free limit.
- Candidate selection itself is pure distance math on already-loaded markers (zero API cost).

## Implemented in this clone
- New map control button: **“Optimize Nearby”**.
- Uses current location (falls back to map center).
- Selects nearest unvisited markers (skips any with a visit date in the last 30 days).
- Prefers walking when the set is dense; otherwise driving.
- Calls Google Directions with `optimize:true`.
- Estimates total time (travel + 3 min × stops).
- Shows the ordered list in a **side panel** (not a popup).
- Draws the route polyline on the map.
- Provides an “Open in Google Maps” button that launches the multi-stop navigation.

Files changed / added:
- `optimize-route.js` — new feature logic
- `map.js` — hooks the control after map init
- `map.html` — loads the new script
- `map.css` — styles for the side panel

## Refinements (status)

Done: 1 (unvisited filter), 2 (custom start), 3 (numbered markers), 5 (fit-to-time), 6 (ETAs, persisted route, settings, mobile-first UI, Done/Next stop via Visit -> Next).
Still open: walk/drive path coloring, cluster suggestions, in-map filters, PWA, sheet write-back (see Build order).

### 1. Stronger unvisited filter
- Skip stops whose `visitdate` is within the last 30/90/180 days (make the window configurable).
- Also respect the existing status / “Do Not Visit” column if present.
- Optional toggle in the side panel: “Include recently visited”.

### 2. Custom start point
- Let the user tap any marker to set it as the route origin instead of always using current location.
- Show a small “Set as start” button in the existing marker info window.
- Or long-press a marker to set start, then press Optimize.

### 3. Route visualization improvements
- Already drawing the polyline (suppressing extra markers so original pins stay visible).
- Next: highlight the ordered markers with numbered icons (1, 2, 3…).
- Optional: color the path by walking vs driving.

### 4. Cluster suggestions (later priority)
- Button “Suggest clusters” that runs a simple density pass (e.g. DBSCAN-style or radius grouping) on the current viewport.
- Lists the densest groups of unvisited stops and lets the user pick one to optimize.
- Useful when the map is zoomed out and many markers are visible.

### 5. Fit-to-hour logic
- After optimization, if projected time > 60 min, drop the farthest stops and re-optimize until it fits.
- Or let the user choose a target duration (30 / 45 / 60 min) before generating.

### 6. UI polish
- Side panel is already in place; next polish:
  - Show estimated arrival time at each stop.
  - Add “Next stop” / “Mark visited” quick actions that update the sheet (or open the existing Visit Details form).
  - Persist the last route so a refresh doesn’t lose it.

## Build order

| # | Step | Status | Depends on | Backend? | Size |
|---|------|--------|-----------|----------|------|
| 1 | Mobile-first pass | Done (6bac1ee) | - | no | L |
| 2 | Done / Next stop | Done (6bac1ee) | 1 | no | M |
| 3 | In-map filter sheet | Done | 1 | no | M |
| 4 | PWA install + offline shell | Done (offline route list without map deferred) | 1 (independent of 3) | no | M |
| 5 | Sheet write-back "Mark visited" | Built; needs Apps Script deploy | 2 | Apps Script | M |
| 6 | Cluster suggestions | Done | 1 | no | M |
| 7 | Walk/drive path coloring | Deferred | mixed-mode routing | no | S |
Ongoing: restrict both API keys by HTTP referrer; fill README from PLAN.md.

3 and 4 are independent and unblock everything cheap; 5 is the only backend work and needs your Apps Script deploy, so it comes after the client features are stable; 6 reuses 3's filtered set; 7 stays deferred.

## Specs for remaining steps

### Step 3: In-map filter sheet
**Goal:** change City/Status/Visited/Name without leaving the map (removes the slow round trip to index.html).

- **UI:** a "Filters" FAB (above Optimize in `#fab-group` in [map.html](map.html)) opens a bottom sheet reusing the sheet CSS pattern from [map.css](map.css) (`#filter-panel` old rules get replaced). Fields mirror [index.html](index.html): City select (same option list; extract to one shared JS array `CITIES` in map.js and have index.html keep its static list or load it), Status, Visited, Name input; all 16px, 48px tall. Buttons: "Apply" (primary) and "Reset". Shows live count "N stops".
- **Logic:** refactor `applyUrlFilters()` in [map.js](map.js) into `applyFilters(f)` taking `{city,status,name,visited}`; `applyUrlFilters` parses the URL then calls it. Apply → `applyFilters`, `history.replaceState` with the same query format `createDynamicURL` produces (`City==='X'`, `S=`, `F=`, `P=`) so links/bookmarks stay valid, and re-fit bounds (existing `setLocations`).
- **Prefill:** sheet initial values come from the parsed URL params; also persist to `localStorage` key `jowla-filters` (same key index.html uses) so both pages agree.
- **Interaction with route:** applying filters clears `routeMarkers`/polyline and hides the route panel (`clearRouteOverlays`, close sheet) since the route was built from the old set; toast "Filters applied".
- **Files:** map.js, map.css, map.html, small touch in index.html (share storage key).
- **Verify:** apply each filter alone and combined; URL updates and reload reproduces the view; count matches marker count; Optimize afterwards uses only the filtered set; filter sheet and route sheet never overlap (opening one closes the other).

### Step 4: PWA install + offline shell
**Goal:** home-screen app, fast cold start, last route/data usable on weak signal.

- **Manifest:** `manifest.webmanifest` (name "Jowla Map", `display: standalone`, `start_url: index.html`, theme `#1a73e8`, icons 192/512 + maskable). Generate icons as PNGs into `icons/`. Link from both HTML pages plus `apple-touch-icon`.
- **Service worker:** `sw.js` at repo root (GitHub Pages scope).
  - Precache app shell: index.html, map.html, map.css, map.js, optimize-route.js, manifest, icons, jQuery (self-host a copy as `vendor/jquery-3.1.1.min.js` so it caches reliably).
  - Strategy: shell = stale-while-revalidate; Google Sheets API response = network-first with cache fallback (cache key = request URL; the key is in the URL, fine); never cache Routes API POSTs, Maps JS, or map tiles.
  - Bump a `CACHE_VERSION` constant to invalidate; HTML references use `?v=` already, so also key the cache on that.
- **Offline behavior:** if Sheets fetch fails and cache exists, load cached data and toast "Offline — showing saved data". The Maps JS API itself needs network, so full offline map is out of scope; when offline show a toast instead of a blank page, and still show the saved route list in the sheet (list + nav links work without the map). Implement by rendering the route panel from `localStorage` before Maps loads (small refactor: `showRoutePanel` doesn't need `google`, only `ensurePanel`).
- **Registration:** `navigator.serviceWorker.register('sw.js')` at end of map.js and index.html, wrapped in feature check.
- **Files:** new manifest, sw.js, icons/, vendor/jquery; edits to both HTML pages and map.js.
- **Verify:** Chrome DevTools > Application: installable, SW active; Lighthouse PWA check; throttle to Offline and reload: shell loads, data from cache, route sheet renders; update flow (bump version, reload twice, new assets served).

### Step 5: Sheet write-back for "Mark visited"
**Goal:** one-tap "Visited" on a stop in the route sheet updates the Google Sheet (the API key is read-only, so this needs a small backend).

- **Transport (as built, 0.18.x):** no backend. Quick-log GETs the public Visit Details Google Form (see Session handoff item 2 for URL and entry ids). Optional relay `apps-script/Code.gs` exists but is not deployed.
- **Client:** `markVisited(stop)` in optimize-route.js posts via `fetch` with `Content-Type: text/plain` (avoids CORS preflight on Apps Script) to the web-app URL stored as a constant `WRITE_URL`; the shared token is entered once in Route settings ("Sync token") and kept in localStorage — not committed to the repo.
- **UI:** extends step 2: the done button gets a long-press/second button "Mark visited…" with a small menu of visit codes (reuse existing codes in data); on success, set `done`, update the in-memory location (`visitdate`) so the recent-visit filter drops it next Optimize, toast "Saved". Failure/offline: queue in `localStorage` (`jowla-write-queue`) and retry on `online` event/next load; show "N pending" in settings.
- **Open decisions for you:** the exact visit-code values and date format the sheet expects; whether VisitDetails form should remain the primary path (this would be a quick shortcut only).
- **Verify:** test against a copy of the sheet first; wrong token rejected; two quick writes both land; offline queue flushes; row matched by rowid not position.

### Step 6: Cluster suggestions
**Goal:** when zoomed out, suggest good walkable/driveable groups of unvisited stops, then optimize one.

- **Algorithm (new `cluster.js`, no deps):** take eligible stops via existing `getStopsInBounds` (same recent-visit/DNV rules) over the visible/filtered set; dedupe with `dedupeByLatLng`; grid-bucket then greedy radius clustering using `haversine` (radius default 0.4 km, min 4 stops); score = stop count minus a small spread penalty; return top 5 with centroid, count, and name of nearest street/first stop.
- **UI:** "Suggest" action in the Optimize FAB area (or a chip row at the top of the sheet) → bottom sheet listing clusters ("12 stops · 0.3 km across"). Tapping one fits the map to it and highlights its markers; a "Optimize this cluster" button calls `runOptimization` with `source` restricted to the cluster and a start = cluster-nearest-to-GPS point. Pure client-side; cap compute to 2000 points.
- **Files:** new cluster.js, small hooks in optimize-route.js (accept explicit `source`; already a parameter of `runOptimization`), map.css.
- **Verify:** known dense area returns a cluster; recent-visited stops excluded; works with filters applied; handles <min stops with a toast.

### Step 7: Walk/drive path coloring (deferred)
Not built until routing supports mixed modes (currently one `travelMode` per route in `requestRoute`). When it does: split into per-leg requests or use per-leg mode, color polyline segments (blue drive, green walk). Revisit after step 6.

### Ongoing
- Confirm Maps JS key and Routes key are HTTP-referrer restricted (key is in client source).
- Fill README with the PLAN.md workflow.

## Bug fixes (from phone screenshot)

### A. Optimize FAB hides another button behind it  [DONE 8bcccf0]
- **Symptom:** on mobile a second dark pill peeks out from behind/below-right of the Optimize pill; it can't be tapped. Likely the Done/Next ("Go: N") pill or sheet peek bar sitting at the same bottom-right position as `#fab-group` (`map.css` `#fab-group`, bottom = `--sheet-peek` + 16px), so they overlap whenever a route is active.
- **Fix:** put every floating button in the single `#fab-group` flex column (locate, Next/Go, Optimize) so they stack with a 12px gap instead of absolutely overlapping; remove any separate fixed-position copy. If the Next pill must stay separate, give it its own slot (e.g. above Locate) and raise `#fab-group` `bottom` by its height via a CSS variable set when it shows. Hide Optimize's duplicate while a route sheet is open if redundant.
- **Verify:** at 390px width with and without a route: no overlap, all buttons tappable, nothing clipped by the sheet peek.

### B. Marker popup has blank space at the top  [DONE 8bcccf0]
- **Cause:** Google's InfoWindow reserves a header row (`.gm-style-iw-ch`) for the close button; our content sits below it, and the dark theme makes it a visible empty band.
- **Fix:** create the window with `headerDisabled: true` in `map.js` (both `new google.maps.InfoWindow` calls, lines ~88 and ~168) and add our own close "×" inside `.iw` (top-right, 44px target) that calls `infowindow.close()`. Fallback CSS: `.gm-style-iw-ch { padding-top: 0; min-height: 0; }` and trim `.gm-style-iw-d` top padding.
- **Verify:** tap a marker: card starts directly with the name, close button works, tall content still scrolls, dark and light themes.
### C. Restore the Apple Maps option (all platforms, no iOS detection)  [DONE 0.11.0]
- **Symptom:** the marker popup "Navigate" in `map.js` (~line 197) is Google-only. Apple support survives only in `optimize-route.js` (`buildAppleMapsUrl`, primary/"Open full route" buttons, per-row "Go"), and it is gated on `isIOS`. The sheet's Apple primary also silently falls back to Google above `MAX_APPLE_STOPS` = 15 stops.
- **Spec:**
  1. Remove `isIOS` entirely (`optimize-route.js` ~line 472 and every use). Apple Maps links (`https://maps.apple.com/...`) work in any browser: they open the Maps app on Apple devices and Apple Maps on the web elsewhere, so always offer both apps.
  2. Add one shared helper `navLinks(lat, lng)` (new small `nav.js`, or exported from optimize-route.js) returning `{apple, google}` URLs. Apple: `https://maps.apple.com/?daddr=LAT,LNG&dirflg=d`; Google: existing `dir/?api=1&destination=`. Use it in the popup, the Go row, and the Next-stop pill so URL logic lives in one place.
  3. Add a setting "Preferred maps app" (Google / Apple) in Route settings, stored in localStorage `jowla-nav-pref`, default Google. The preferred app is the primary button; the other is always shown as a secondary link.
  4. Popup: primary "Navigate" opens the preferred app; a second button "Open in Apple/Google Maps" opens the other one.
  5. Route sheet: show both Google and Apple buttons for everyone. When more than 15 stops, split Apple into 15-stop segments like `buildGoogleMapsSegments` ("Apple Maps – Segment N") instead of dropping it.
- **Files:** map.js, optimize-route.js, map.css (secondary button style), settings markup in map.html.
- **Verify:** on iPhone, Android and desktop the popup, Next pill, row Go and sheet all show both apps; the preference flips which is primary; 16+ stops yields multiple Apple segments; no reference to `isIOS` remains.
### D. Settings controls should look like buttons  [DONE 0.11.1]
- **Problem:** "Route settings" and "Sync sheet" in the route sheet are bare `<summary>` / text links (`optimize-route.js` ~line 517, sync settings bound by `bindSyncSettings`), so users don't realize they can be tapped.
- **Fix:** style both as real buttons: `.settings-btn` with the `.iw-btn.alt` look (light-blue fill, blue bold text, 1px border, 8px radius, min-height 44px, full-width or side by side), a leading icon (gear / refresh) and a trailing chevron that rotates when open. Keep `<details>`/`<summary>` for accessibility but apply the button styles to `summary` and remove the default disclosure marker; add `:active` and `:focus-visible` states.
- **Files:** map.css, optimize-route.js (markup/classes), sync settings markup.
- **Verify:** both controls read as buttons at 390px, 44px tap targets, open/close works, keyboard focus visible.

### E. Implement the Apple Maps change  [DONE 0.11.0]
Build section C exactly as specified (shared `navLinks` helper, remove `isIOS`, "Preferred maps app" setting, popup second button, both apps in the sheet, 15-stop Apple segments). Steps 3-6 are now done, so this is the next code task.

### F. Start and end locations in the route and total time  [DONE 0.12.0, saved places not built]
- **Goal:** the user's day starts and ends at a known place (home, office, car). Total time must include getting from the start to the first stop and from the last stop to the end, and the end can differ from the start.
- **Options (Route settings):** "Start" = GPS (default) / custom point (existing marker "Set as start") / saved place; "End" = Same as start (default) / Different location. "Different location" is set by the same marker-popup action ("Set as end", next to "Set as start") or by a saved place; shown as a green flag marker, with "clear" like start. Persist in `opts` and localStorage with the route.
- **Routing:** in `requestRoute` (`optimize-route.js` ~245) when an end is set, use it as `destination` and make all candidates intermediates with `optimizeWaypointOrder`; for "same as start" the destination equals the origin (round trip). The old last-candidate-as-destination behavior is removed: the end is always a location, never a stop. The final leg adds an entry to `legSecs`.
- **Total time:** `totalMins` = all legs including the return/end leg + `AVG_VISIT_MINS` per stop (not for the end point). Fit-to-time (`targetMins` loop, ~line 223) uses this full total, so stops are dropped until start-to-end fits. Summary shows e.g. "12 stops · ~58 min · ends at Home 4:42 PM".
- **UI:** the end point appears as a final row in the stop list (no Visit/Done buttons) with its ETA. Google/Apple navigation URLs use the chosen end as `destination` (Apple/Google segments: final segment ends at the end point).
- **Edge cases:** end equals start with one stop; end unreachable by mode; Routes API waypoint cap (25 intermediates) still applies.
- **Verify:** same-start/end round trip adds the return time; different end changes the order and total; fit-to-time respects it; clearing the end returns to same-as-start; persisted route restores the end.
## Session handoff (state at v0.28.0 on `main`, live on GitHub Pages; read this first)

**How to work:** work on `main` (or a branch fast-forwarded to it); GitHub Pages serves `main`: https://furqankhan123.github.io/ . Commit + push each non-trivial change. Release with `node tools/bump-version.js X.Y.Z "changelog line" ["plan row"]` (updates config.js version, every `?v=`, `CACHE_VERSION`, CHANGELOG, PLAN row). Run `node tests/run.js` (syntax check of every JS file plus all `tests/*.test.js`) before pushing; CI runs it too. Live site: https://furqankhan123.github.io/jowla-map/map.html (Pages takes ~1-2 min; `curl .../sw.js | grep CACHE_VERSION` shows what is deployed). After a deploy the service worker serves the old files, see testing tips.

**Privacy rules (the owner enforces these):** never put real addresses, names or coordinates in the repo, commit messages or PLAN. Playwright snapshots/screenshots contain real names: `.playwright-mcp/` is gitignored; if you pass a `filename` to `browser_snapshot` it must be under that folder (or the scratchpad), NEVER the repo root (a snapshot `places.md` was once committed by mistake and history had to be rewritten). Never run quick-log / "Log visit" in tests without the owner's say-so: it writes to the real sheet via the Visit Details form.

**Built and live (Rounds 1-7 complete):** mobile-first sheet; Optimize (GPS start, fit-to-time, ETAs, numbered markers); Go/Log/done flow; quick-log chips; in-map filters; cluster suggestions; PWA shell + offline route list; round trip by default, custom end by address (Places API (New) + Geocoder) or saved place; Walk/Drive/Auto; Google/Apple segment links (`segments.js`); preferred maps app; first-run tour; Refresh data; local visit ledger; sheet-load retry.
Round 7 (0.22.0-0.24.6): "[auto] maybe rental" rows count as never visited and rank last (`isAutoVisit`); Next-stop line above Go/Log; short summary line ("11 stops · 60 min · car · ends 7:09 PM", long end names truncated); green route pins above clusters with "Hide other pins" (other pins stay hidden on refresh/filter while a route is shown, `window.pinsHiddenForRoute`); bigger done toggle; start source label (GPS / map center / custom); Title Case names (list, next line, popup; `window.titleCase`); driving requests send GPS `heading` (only when moving, speed > 2 m/s) and `sideOfRoad`, with a plain retry on HTTP 400; Settings: "Stop choice" (Nearest / Most visits per hour, `bestStopSet` in logic.js, default Nearest) and "Fewer U-turns" (Off by default; `decodePolyline`, `countTurns`, `streetSweepOrder` in logic.js; if Google's order has 2+ U-turns a street-sweep order is requested with `optimizeWaypointOrder:false` and the cheaper of the two is kept); clusterer uses `SuperClusterViewportAlgorithm` (only viewport markers attached, 39k -> ~200); `gmp-click` + `gmpClickable` on pins; `loading=async`; filtered views fit to the central 80% of pins; desktop keeps the floating buttons visible.
0.28.0 (start-route prompt): every new route (Optimize FAB, settings Optimize, cluster suggestion, Find more, or "New route" in the re-plan prompt) first opens a "Start a route" card (`askRouteStart` in optimize-route.js): **Return to** (Back to start / saved places / Other address with Places autocomplete) and **Back by** (clock time, default now + 60 min rounded up to 15 min, or No limit). It sets `opts.defaultEnd`, `opts.returnTime`, `opts.noLimit`; the minute budget for that run is `runTarget` (`minsUntil` in logic.js) and the route stores `returnBy`; the end-row ETA turns red (`isLate`) when it runs past `returnBy`. The old "Target time" setting was removed (stored `targetMins` is deleted on load). `estimateTourMins` / `bestStopSet` now take the end point for the closing leg. Re-plan remaining skips the card. Needs phone check (time picker on iOS/Android).
0.26.3-0.27.1 (route entry street): `sideOfRoad` removed (undivided residential streets: both sides visited from one stop); address waypoints tried and reverted (entered from a back-to-back street); now snap-based pin nudging (`fixBadSnaps` / `computeNudge` in optimize-route.js, cache `jowla-nudge-v2`), confirmed on the phone. Lessons: the reverse geocoder's nearest road does NOT predict Google's snap, use `legs.endLocation` from the Routes response; `haversine` returns km; a Playwright browser keeps an old service-worker copy, unregister and clear caches before testing live.
0.24.7 (Round 8 fixes 8.1-8.3): desktop Minimize really collapses the route card (a CSS specificity bug made it a no-op); maybe-rental popups hide the automation comment and script date; a maybe-rental stop logged on this device (`loc._localVisit`) stops being `_auto`, so it is not offered again.

0.24.13-0.25.0: reopening the app keeps the saved route list closed (route FAB opens it; `restoringRoute` flag in optimize-route.js); address line 1 (`addressLine1` in logic.js) shown small under stop names in the list and under the Next line (named stops only); pin images no longer `loading=lazy` and clusterer `viewportPadding` 300 to reduce pan flicker (did not help). Real cause of the pan/zoom flicker (seen in owner screen recordings): the clusterer's `render()` removes old cluster markers one frame after creating new ones and new advanced markers take longer to appear on a phone, so all clusters vanish ~250ms. 0.25.1 makes the viewport algorithm stick until the map moves 200px; 0.25.2 overrides `clusterer.render` in `map.js` to remove old markers after a delay (now 150ms, 0.25.4); 0.25.3 uses a plain styled-div cluster renderer instead of the stock SVG (less lag). Owner confirmed on phone 2026-11-20: no flicker, lag acceptable. Headless desktop cannot reproduce the blank gap; "Clear route" button in the route panel (calls `window.clearRoute`); index.html City is now a typeable input + datalist (blank or "All" = all cities).

**Verified live in Playwright (native tools, 390x844 unless noted):** everything above plus filters, cluster suggestions, mid-route re-plan, saved places (save, use as end, delete), end-point autocomplete, Refresh data, Walk + Apple Maps preference, offline reload (cached data + saved route list), tour, desktop 1280x800 layout, done state surviving a reload, and quick-log: all three chips (No Response, Left Message, Gave Targheeb) each sent a 200 formResponse GET and the sheet row updated (done once, on a single test row agreed with the owner, 2026-11-18).

0.24.7 verified live (1280x800, native clicks): Minimize hides list + primary row and shows "+", Expand restores; maybe-rental popup shows name, "maybe rental" tag, address, buttons only; a normal pin still shows Comments + Last visit; `ledgerRecord` on an auto row clears `_auto` and sets `_visitMs`, undo restores (local only, nothing sent).

**Verified facts (don't re-derive):**
- History rewritten on 2026-11-18 and the repo re-created as `jowla-map` (Pages: https://furqankhan123.github.io/jowla-map/). All SHAs before it are gone (404). Re-clone, never pull or push, from any older clone. `tests/pii.test.js` guards against real data in tracked files. Open: sheet exposure via the public API key (D4, see Round 9 residual risk).
- Desktop route-card CSS: `#route-panel:not(.half):not(.full) #route-panel-body` (2 ids + 2 classes) outranks `#route-panel.minimized ...` (2 ids + 1 class); any new "always show" rule must also carry `:not(.minimized)`.
- Google segment URLs: explicit `origin` (previous destination) + raw `lat,lng` waypoints joined by `|` works; encoded commas made the Google Maps app load forever.
- Apple Maps: a fixed `source=` makes Apple show only **Steps**; omitting it (start = Current Location) shows **Go** (CONFIRMED on iPhone). Apple's practical cap is 15 points per link.
- Places legacy API is unavailable for new projects; the key must allow Places API (New) and Geocoding API.
- The Routes API accepts `sideOfRoad` on intermediates together with `optimizeWaypointOrder`; `heading` goes on the origin location.
- `SuperClusterViewportAlgorithm` throws `fromLatLngToDivPixel of undefined` if `addMarkers` runs before the map projection exists (cold load); `setLocations` wraps it in try/catch and the clusterer redraws on idle. Do not remove that guard (it surfaced as "Could not load stops").
- `clusterer.clearMarkers(true)` skips the redraw (markers stay on screen); use `clearMarkers()`.
- The Visit Details form is a plain GET: quick-log mimics it with a no-cors GET and the same query string (`entry.647159166` DB, `entry.589985326` ID, `entry.459245489` name, `entry.607683347` visit code). Empty Language/Comments must be OMITTED (empty checkbox value = 400).
- Sheet: visit codes `No Response`, `Left Message`, `Gave Targheeb` (plus `Do Not Visit`, `[auto] comment update`). Date format `October 25, 2026`. `rowid` (column V, index 21) is the row number; ~39,700 rows load. The Sheets key is referrer-restricted (curl returns 403, correct), so read the sheet only from the live page.

**Testing tips (learned the hard way):**
- Use the Playwright MCP native tools (browser_click / browser_type / browser_select_option / browser_take_screenshot) for UI tests, as the owner asked; `browser_evaluate` / `browser_run_code_unsafe` only for read-only checks, geolocation stubs and `setOffline`. Clicks by role/text work (`getByRole('button', {name: 'Optimize nearby'})`); the cluster sheet's buttons need `.cs-go` because the map's Optimize button shares the name.
- After a deploy the service worker serves old files: unregister the SW and delete caches (`navigator.serviceWorker.getRegistrations()`, `caches.keys()`), then load, wait ~15 s, load again; confirm `JOWLA_CONFIG.version` in the page. Parallel `browser_take_screenshot` right after `browser_navigate` can capture the loading state; take another one.
- Geolocation is not available in the Playwright browser (Optimize falls back to the map center after ~10 s). To test GPS paths stub `navigator.geolocation.getCurrentPosition` (e.g. to `{coords:{latitude,longitude,heading,speed,accuracy}}`) before clicking Optimize. Zoom the map to ~15 first, or Optimize has too few stops.
- With ~39k rows, click pins by role name (`getByRole('button', {name: 'SOME NAME'})`) at zoom 19; clusters swallow them at lower zoom.
- The sheet panel toggles open/closed when you click the summary; Route settings and Places are `<details>`: click twice if a click did nothing. Settings only exist in the DOM once a route (and panel) exists.
- In the bash tool, avoid backticks/`$(` inside commit messages and `sed` strings; put multi-line edits in a Python script file in the scratchpad (there were repeated quoting failures with inline heredocs).

**Open items (pick up here):**
1. **Phone checks still pending** (cannot be done in Playwright): real GPS start + heading hint on a moving phone, Apple Maps "Go" vs "Steps" with the new routes, touch layout and chip sizes, quick-log chips on a real phone, Apple/Google segment navigation, haptics-free tap targets (done toggle is 44px).
2. **Evaluate 7.8 / 7.9 / 7.10 with real data:** count back-and-forth segments and minutes with and without `sideOfRoad`+heading on ~5 saved areas (use `countTurns(decodePolyline(route.encoded))` from the console); compare "Most visits per hour" vs "Nearest" in sparse areas (in a dense area both gave the same 15-stop set) and flip the default only if it helps; find a route that really has 2+ U-turns to see the street-sweep fallback win (it was only forced with a faked count, and the 0.24.0 test route had 0 U-turns and ~21 left turns, which suggests the left-turn weight may be too noisy: tune `0.3 min per left turn` or drop it).
3. **Cluster "Optimize" start:** from the cluster sheet the route starts at GPS / map center, so from far away only 2 of 22 stops fit the 60 min target. Consider starting the tour at the cluster (or telling the user the start is far away).
4. **Title Case acronyms:** `titleCase` turns "USA" into "Usa" (seen on an organisation name ending in "USA"); keep short all-caps tokens or a small whitelist.
5. **Remaining Google console warning** `<gmp-advanced-marker>: Please use addEventListener with 'gmp-' events instead of addListener` comes from the vendored markerclusterer 2.5.3 (cluster markers), not our code; fix by upgrading the vendor file if a newer release uses `gmp-click`.
6. **6.23 walk/drive path coloring** stays deferred (needs per-leg modes).
7. **Quick-log risk:** the form/pipeline is owned by someone else; if it changes, direct mode fails silently (opaque response). `apps-script/Code.gs` remains an optional relay for confirmed delivery.
8. **Ongoing (owner, Cloud Console):** keep both API keys HTTP-referrer restricted, add per-key API restrictions and a daily Routes API quota cap (both keys are currently the same string in `config.js`).

Round 6 and Round 7 below are the ordered plans that were worked through; all items are DONE except 6.23 (deferred) and the evaluation work listed above.

## Round 9: PII purge (repo, commit history, branches, GitHub)  [DONE 2026-11-18, option 6A: repo deleted and re-created as jowla-map]

**Goal:** no real names, addresses, coordinates or sheet row ids anywhere in the repo, in any commit (content or message) reachable from any ref, or on GitHub; only `main` remains. Never write the PII values themselves into this file, a commit or an issue; refer to them by file/commit.

### Status (2026-11-18)
Decisions: D1 delete and re-create the repo, D2 replace author email with the GitHub noreply address (also dropped Claude co-author/session trailers and mapped the 19 Claude-authored commits to the owner), D3 delete tags, D4 sheet exposure stays a separate item. Done: mirror backup, re-scan, history rewritten in a clean clone (rowid / name / organisation text replaced, places.md removed, only main, no tags), tests/pii.test.js added (0.24.8). Left: owner deletes and re-creates the GitHub repo, push, re-enable Pages, verify old SHAs 404, local cleanup (see the runbook status block).

### Audit (2026-11-18, 124 commits, all refs)
- **Scans run:** every added/removed line of `git log --all -p` plus commit messages against address / TX zip / 5-decimal coordinate / phone / email patterns, and against ~590 name tokens taken from the local Playwright snapshots (real data, gitignored). Only a fake example address was found by the patterns.
- **Found in history (and in HEAD until the commit that added this section):** three items in PLAN.md: a household first name used as an example in 7.2, a real organisation name from the sheet in handoff item 4, and a real sheet row id in the quick-log verification note (also in several older versions of the PLAN and its handoff). HEAD was scrubbed in the same commit that added this section; history still holds them.
- **`places.md` (the snapshot committed by mistake):** gone from every branch, but the two commits that added it are still (a) in the local reflog (`git log --all --reflog -- places.md` lists them) and (b) **served by GitHub at their SHA (HTTP 200 on 2026-11-18)**. A normal history rewrite does not remove these; see step 6.
- **Refs:** `main`; local + remote `claude/marker-clustering` and remote `claude/implement-plan-md-qjez3u`, both 0 commits ahead of main (fully merged, safe to delete); tags `v0.5.0`, `v0.6.0` (merged). No stashes, no open or closed PRs, 0 forks, repo is public.
- **Owner identity:** 105 commits carry the owner's personal email as author/committer (GitHub shows it). Optional to replace, owner decision.
- **Local only, not in git:** `.playwright-mcp/` (259 files, real names) and the scratchpad; delete after sessions.

### Steps
Followed the runbook (now deleted): a self-contained runbook for a fresh session (owner decisions D1-D4, backup, re-scan script, git-filter-repo with value-free regexes, branch/tag deletion, re-create the repo or force-push + GitHub Support, local cleanup, verification, a PII guard test). Summary: back up, rewrite, delete `claude/*` branches (and the tags), publish clean `main`, make the old SHAs 404, re-clone everywhere.

### Residual risk outside git (D4 DECIDED 2026-11-18: accept, with mitigations)
- The app must stay open access (no tokens, no sign-in for users), so the sheet rows are readable by anyone who can load the app or read `config.js`. A referrer restriction only stops browsers. Authentication (private sheet + Apps Script relay + token) was rejected by the owner for that reason.
- **Mitigations to do (owner, Google Cloud console):** (1) use two separate API keys: the Maps/Routes/Places key for `apiKey` and a second key restricted to the Sheets API only for `sheetsKey` (today both fields hold the same key); (2) HTTP-referrer restrict both to `https://furqankhan123.github.io/jowla-map/*`; (3) set a low per-day quota on the Sheets API and a budget alert; (4) share the sheet "Anyone with the link: Viewer", never Editor; (5) rotate both keys now, because the old keys were public in the old repo history (the history is gone, but treat the keys as seen).
- **Mitigation in code: DONE 0.24.9.** The app fetches only the columns it uses (`sheetRanges` in `config.js`, via `values:batchGet`, rebuilt by `mergeColumnRanges` in `logic.js`), so the other columns are never requested through the app. Anyone with the key can still request them directly.
- Do not test the exposure by sending spoofed requests.

## Round 8: owner screenshots + improvement review (collected 2026-11-18 at 0.24.6)

Source: owner screenshots (maybe-rental popup, desktop route card) and a Playwright pass at 1280x800 on 0.24.7. Order rule as before: visit-data issues first, then the route card, then polish. Sizes: S < 1h, M a few hours.

| # | Item | Type | Size | Status |
|---|------|------|------|--------|
| 8.1 | Maybe-rental popup shows "Comments: [auto]: maybe rental" and the script date as "Last visit" | bug | S | DONE 0.24.7 |
| 8.2 | Desktop Minimize leaves the ordered list visible | bug | S | DONE 0.24.7 |
| 8.3 | A maybe-rental stop logged via Log visit / done toggle stays `_auto` and is offered again | bug | S | DONE 0.24.7 |
| 8.4 | Popup "Visit Details" marks the route stop done just by opening the form | bug/UX | S | open |
| 8.5 | Minimized state is lost on any re-render | UX | S | open |
| 8.6 | Maybe-rental pins look like never-visited pins on the map | UX | S | open |
| 8.7 | Quick-log chips in the marker popup for route stops | UX | S | open |
| 8.8 | Desktop card summary wraps to two lines at 340px | polish | S | open |
| 8.9 | Escape key closes popup / minimizes the card on desktop | polish | S | open |

### 8.4 Visit Details marks done on open
- `map.js` popup link runs `markRouteStopDone(window.__popupLoc)` on click, which also writes the local ledger (6.2). If the user opens the form and backs out, the stop is marked done and dropped from the next Optimize.
- **Fix:** keep the mark (it is usually right) but show the action toast "Marked done · Undo" (the quick-log Undo pattern in writeback.js), or mark only when the page regains focus after the form tab.
- **Verify:** open Visit Details, close the tab, tap Undo: the row is undone and the ledger entry is gone.

### 8.5 Remember minimized
- `showRoutePanel` (`optimize-route.js` ~line 1000) always removes `.minimized`, so a settings change, mid-route re-plan or Refresh data expands the card again. Store the state in localStorage `jowla-route-min` (desktop only) and reapply it after render; a freshly built route still opens expanded.

### 8.6 Distinguish maybe-rental pins
- 378 rows are `_auto`. Give them a grey or hollow paddle so they are not confused with real never-visited stops. Popup and route rows already carry the "maybe rental" tag.

### 8.7 Quick-log from the popup
- When the popup's location is a stop on the current route, show the three quick-log chips (No Response / Left Message / Gave Targheeb) under the buttons, reusing `quickLog` and its cooldown + Undo window (6.1, 6.3). This saves opening the sheet when the user taps a house on the map. Never test it against the real sheet without the owner's OK.

### 8.8 One-line desktop summary
- "10/11 stops · 60 min · 🚗 · ends 9:38 PM" wraps at 340px because of the two header buttons. Widen the card to 360px or drop "stops" to "10/11 ·" when it would wrap; the full text stays in the `title`.

### 8.9 Keyboard on desktop
- Escape closes an open popup first, otherwise minimizes the route card. Header buttons already have titles; add `aria-expanded` on the Minimize button.

## Round 7: owner ideas + live UI review (collected 2026-11-18 at 0.21.4; ALL DONE 0.22.0-0.24.6, see the handoff for what still needs evaluation)

Source: owner requests (7.1-7.3, 7.8-7.10) and a Playwright pass on the live site at 390x844 (load, tour, Optimize, sheet peek/half/full). Order rule as in Round 6: wrong-stop/visit-data issues first, then the main route sheet, then routing quality, then polish. Sizes: S < 1h, M a few hours, L a day+.

| # | Item | Type | Size | Depends on |
|---|------|------|------|-----------|
| 7.1 | "[auto]: maybe rental" rows count as unvisited, ranked last | data/bug | S | - |
| 7.2 | Next-stop name on its own line above Go / Log | UX | S | - |
| 7.3 | "ends at start 6:16 PM" -> "ends at 6:16 PM" | UX | S | - |
| 7.4 | Shorter summary line (no wrap at 390px) | UX | S | 7.3 |
| 7.5 | Route stops readable over the clusterer | UX/bug | S | - |
| 7.6 | Bigger, clearer done toggle | UX | S | - |
| 7.7 | "starts at GPS" is wrong after the map-center fallback | bug | S | - |
| 7.8 | Fewer U-turns: GPS heading + arrive on the house's side | routing | S | - |
| 7.9 | Pick the stop set with the most visits per minute | routing | M | 7.1 |
| 7.10 | Turn-aware ordering (U-turn / left-turn penalty) | routing | L | 7.8 |
| 7.11 | Display names in Title Case | polish | S | - |
| 7.12 | Leftover handoff items 1-4 (DOM markers, toast, gmp-click, quickLog ledger) | cleanup | M | - |

### 7.1 "[auto]: maybe rental" rows count as unvisited, ranked last  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- **Finding (live data, 39,671 rows):** 384 rows have visitcode `[auto] comment update` and a comment starting `[auto]: maybe rental`. 378 have only that tag; 6 have human text after it (e.g. "No response", "Dog at home"). Their `visitdate` is the date the automation ran, not a visit, so today the recent-visit window (`getStopsInBounds` in [optimize-route.js](optimize-route.js)) and the Visited filter (`matchesFilters` in [logic.js](logic.js)) wrongly treat them as visited.
- **Fix:** in `prepRow` ([map.js](map.js)) set `loc._auto = true` when visitcode contains `[auto]` and the comment, after removing the `[auto]: maybe rental` tag, is empty; for `_auto` rows set `_visitMs = null` so every filter and the recent-visit rule see them as never visited (keep the raw date for the popup). In `runOptimization`, sort `_auto` rows after real candidates (e.g. sort key `dist * 3`, or real rows first and auto rows only to fill up to `MAX_STOPS`). Route rows and the popup show a small grey "maybe rental" tag. Put the detection in `logic.js` (`isAutoVisit(loc)`) with a unit test using synthetic rows.
- **Owner decision:** the 6 rows with human text after the tag. Recommended: treat them as real visits (keep their date), since a person added a note.
- **Verify:** a synthetic auto row dated yesterday is eligible for Optimize and shows under "Not yet visited"; in a view with enough real unvisited stops, no auto rows are picked; with few, they fill the end of the list. The local ledger (6.2) still wins when the stop is actually logged.

### 7.2 Next-stop name on its own line above Go / Log  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- **Finding:** the primary row is one green pill "Go: 1. <name>" next to "Log visit ✓"; long names get cut or wrap inside the button, and the name is the button label, so a tap on the name starts navigation.
- **Fix:** in `updateDoneUi` ([optimize-route.js](optimize-route.js)) render `#route-primary` as: a line "Next · 1. Name · 5:21 PM" (bold name, ETA from `computeEtas`, wraps freely, not a link), then a row with **Go** (preferred app, icon + "Go") and **Log visit ✓**, then the quick-log chips. Same change for the offline route list (6.14).
- **Verify:** 390px, short and very long (two-line) names: the buttons keep the same size and position; the tour's sheet step still points at the Go button.

### 7.3 "ends at start 6:16 PM" -> "ends at 6:16 PM"  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- Both `routeSummaryText` and the summary built in `showRoutePanel` ([optimize-route.js](optimize-route.js)) use `end.name`, which is the literal `'start'` for a round trip (`same: true`). Show the name only for a saved place or custom end ("ends at Home 6:16 PM"); for a round trip show "ends at 6:16 PM". Build the text in one helper so the two copies cannot drift.

### 7.4 Shorter summary line  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- "15 stops · ~58 min · driving · ends at start 6:16 PM" wraps to two lines at 390px and pushes the buttons down in peek. Use "15 stops · 58 min · 🚗 · ends 6:16 PM" (walk icon for WALK); full wording stays in the `title`/aria-label.

### 7.5 Route stops readable over the clusterer  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- **Finding:** numbered route dots are blue circles like the cluster bubbles, and clusters sit on top of them (screenshot: route 11/14/15 hidden under "17", "3", "2" bubbles). With 15 stops the route is hard to follow.
- **Fix:** while a route is shown, give route markers a higher `zIndex` than clusters and a distinct style (green fill or dark with white ring); add a "Hide other pins" toggle on by default during a route that removes the non-route markers from the clusterer (`clusterer.clearMarkers` / re-add on close). The next stop's dot is larger.
- **Verify:** every route number is visible at the fitted zoom; closing the route restores all pins and clusters.

### 7.6 Bigger, clearer done toggle  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- The row toggle is a small thin "○" (about 20px, low contrast). Make it a 44px tap target with a 24px outlined checkbox circle that fills green with ✓ when done; keep aria-pressed.

### 7.7 "starts at GPS" after map-center fallback  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- When geolocation fails, `optimizeCurrentView` falls back to the map center but the list still says "starts at GPS". Pass the start's source (`gps` / `center` / place name) into the route and show "starts at map center".

### 7.8 Fewer U-turns: GPS heading + arrive on the house's side (cheap, no extra cost)  [DONE 0.22.2: sideOfRoad verified live (200); heading needs phone GPS; U-turn A/B comparison still to do]
- **Context:** the Routes API has no "avoid U-turns" or "avoid left turns" option (route modifiers are only tolls, highways, ferries, indoor). Also, turn-by-turn comes from Google/Apple Maps each time Go is tapped; our route only decides the **order** of stops, and the nav app picks the turns between them. So the levers are: the order, the start direction, and the side of the street we arrive on.
- **Fix in `requestRoute` (DRIVE only):** add `heading` to the origin's `location` from `pos.coords.heading` when the phone is moving (non-null, speed > 2 m/s), so the route does not start with a U-turn; set `sideOfRoad: true` on each intermediate so Google routes to arrive on the side of the road the house is on (avoids passing it and turning back). Check that both work with `optimizeWaypointOrder` (it rejects `via` waypoints; `sideOfRoad` and `heading` should be fine) and keep the field mask unchanged.
- **UPDATE 0.26.3:** `sideOfRoad` was REMOVED. The app is used on undivided residential streets where both sides are visited from one stop; forcing the kerb side pushed opposite-side stops later in the order (a stop right after #4 got visited last). Only the origin `heading` hint remains. If order is still off, next step is merging opposite-side stops (within ~30 m) into one waypoint.
- **UPDATE 0.26.4:** after removing `sideOfRoad`, stops whose pin sits on a boulevard behind the houses (or inside a cul-de-sac) were routed to the nearest road to the pin (out-and-back on the boulevard). Intermediates now go out as `{ address }` when the stop has a street address (`waypointFor` in logic.js), else lat/lng; HTTP 400 retries with plain lat/lng. **Reverted in 0.26.5:** a live test on 4 stops of one street showed address waypoints entering from a back-to-back neighbour street (4/4) while pin lat/lng entered from the right street (3/4). **0.27.0-0.27.1 (pin nudging):** a reverse geocode at the pin cannot predict Google's snap (it said the right street for a pin that snapped to the boulevard), so 0.27.1 uses the real snap: `requestRoute` also asks for `legs.endLocation`, `fixBadSnaps` reverse-geocodes each snapped point (a point on a road), and for stops snapped to a street other than their address (`sameStreet`, logic.js) `computeNudge` moves the waypoint to the middle of the arc of ring points (12 points at 15/25/40 m, `arcCenter`) whose road matches, then routes once more (a second Routes call, only on the first run). Cached per stop in localStorage `jowla-nudge-v2` (reset by clearing site data); DRIVE only; geocoding errors keep the pin; the stop keeps its pin. Live check: a stop whose pin snapped to the boulevard snapped to the address street after the retry (2 route calls). Needs phone check.
- **Verify:** compare the polyline on 5 saved test areas with and without; count back-and-forth segments (7.10's detector) and total minutes; keep it only if U-turns drop without much added time.

### 7.9 Pick the stop set with the most visits per minute  [DONE 0.23.0, default still Nearest until compared live]
- **Problem:** candidates are the 15 nearest eligible stops from the start, then trimmed to fit the time target. Nearest is not the same as most efficient: a tight block 4 minutes away often beats scattered houses 1-2 minutes away.
- **Fix (client-side, no extra API calls):** reuse `findClusters` ([logic.js](logic.js)) on the eligible stops in view; for each cluster and for the current nearest set, estimate `stops / (drive to cluster + estimateTourMins + return)`, and send the best set to the Routes API. Show which was chosen ("Best block: 14 stops, 3 min away"); Route settings gets "Stop choice: Nearest / Most visits per hour" (default the latter once tested).
- **Verify:** unit test with synthetic points (a far dense cluster beats near scattered points); live: visits per hour in the summary goes up vs the nearest set in the same places.

### 7.10 Turn-aware ordering (U-turn / left-turn penalty; experimental)  [DONE 0.24.0, experimental: detector + setting live-checked (0 U-turns, 21 lefts on one test route); street-sweep alternative only unit-tested, needs a route with 2+ U-turns]
- **Honest limit:** true "easiest drive" (no left turns, no U-turns) needs a routing engine with turn costs (GraphHopper or Valhalla, self-hosted or paid); Google's free-tier products do not offer it. Not planned.
- **What we can do:** decode the returned polyline (already stored as `encoded`) and count sharp reversals (bearing change > 150° within ~50 m = U-turn) and left turns (change of -60° to -120°, right-hand traffic). Build a second order client-side ("street sweep": group stops by street name parsed from `address`, visit each street once in one direction, chain streets by nearest end, prefer right turns) and request it with `optimizeWaypointOrder: false` only when Google's order has 2 or more U-turns. Keep whichever has fewer `minutes + 1 min per U-turn + 0.3 min per left turn`. That is at most 2 Routes calls per Optimize; behind a setting "Fewer U-turns (uses one more request)".
- **Verify:** the detector unit-tested on synthetic polylines; live comparison over 10 areas: U-turns and left turns per route before/after, and the added minutes.

### 7.11 Display names in Title Case  [DONE 0.22.0-0.22.1, live-checked in Playwright]
- Many names are ALL CAPS and wrap to three lines in the list. Show `toTitleCase(name)` in the list, the next-stop line and popups (display only; never change data sent to the form).

### 7.12 Leftover handoff items  [DONE 0.23.1-0.23.2 and handoff item 1 (0.23.4: SuperClusterViewportAlgorithm, 39k -> 3-197 attached markers, live-verified)]
- Handoff open items 1-4 are still open at 0.21.4 (the `gmp-click` warning still appears in the console on load). Do them as one cleanup release after 7.1-7.7. Also seen in the console: "Google Maps JavaScript API has been loaded directly without loading=async"; add `loading=async` to the dynamic script URL in `config.js`/the loader and check the `callback` path still runs.

## Round 6: code review findings (collected at 0.18.4; ALL DONE 0.18.5-0.21.0 except 6.23 deferred; live-tested at 0.21.4, see handoff)

Order rule: bugs that lose or misrecord visits first, then performance at ~45k rows, then reliability/offline, then maintainability, then features. Each item is one release unless marked otherwise. Sizes: S < 1h, M a few hours, L a day+.

| # | Item | Type | Size | Depends on |
|---|------|------|------|-----------|
| 6.1 | Quick-log double tap logs the next stop (DONE 0.18.5) | bug | S | - |
| 6.2 | Visited stops come back in the next Optimize (DONE 0.18.6) | bug | M | - |
| 6.3 | Quick-log real Undo window (DONE 0.18.8) | bug | S | 6.2 |
| 6.4 | ETAs ignore progress (DONE 0.18.9) | bug | S | - |
| 6.5 | Optimize silently replaces a route in progress; "Continue from here" (DONE 0.19.0) | bug/UX | S | 6.2 |
| 6.6 | Data load failure = blank page; map waits on data (DONE 0.19.1) | bug | S | - |
| 6.7 | Stale custom-start UI text and dead code (DONE 0.19.2) | cleanup | S | - |
| 6.8 | "More than N days" filter drops never-visited stops (DONE 0.18.7) | bug? | S | - |
| 6.9 | Precompute row fields + debounce filters (DONE 0.19.3) | perf | S | - |
| 6.10 | Marker rendering at 45k rows (Advanced Markers + clustering) (DONE 0.21.0) | perf | L | 6.9 |
| 6.11 | Fewer Routes API calls per Optimize (DONE 0.19.4) | perf/cost | S | - |
| 6.12 | Service worker update prompt; keep offline data across deploys (DONE 0.19.5) | reliability | S | - |
| 6.13 | Refresh sheet data without reloading (DONE 0.19.6) | reliability | S | 6.2 |
| 6.14 | Offline route list before Maps loads (DONE 0.19.7) | reliability | M | 6.6 |
| 6.15 | One config + one version string (DONE 0.19.8) | maintenance | S | - |
| 6.16 | Remove jQuery (DONE 0.19.9) | maintenance | S | 6.15 |
| 6.17 | Unit tests for pure logic + CI (DONE 0.19.10) | maintenance | M | 6.15 |
| 6.18 | Shared city list for index.html (DONE 0.19.11) | maintenance | S | - |
| 6.19 | Travel mode chosen from stop spacing, not distance from start | feature | S | - |
| 6.20 | Cluster empty state mentions active filters (DONE 0.19.13) | feature | S | - |
| 6.21 | Real PWA icons (DONE 0.19.14) | feature | S | - |
| 6.22 | Saved places for start/end (DONE 0.20.0) | feature | M | 6.7 |
| 6.23 | Walk/drive path coloring (step 7) | feature | - | deferred |

### 6.1 Quick-log double tap logs the next stop
- **Problem:** `quickLog` ([writeback.js](writeback.js) ~114) calls `markRouteStopDone`, which runs `updateDoneUi` and immediately re-renders the chips for the *next* stop in the same place. A double tap (or a slow first response) lands on the new chip and logs the next stop with the same code.
- **Fix:** after a chip tap, disable all quick chips and the Log button for ~1.5 s (CSS class `.cooldown`, `pointer-events:none`, dimmed), and render the next stop's chips with a short fade-in. Also ignore a second `quickLog` for the same `rowid` within 10 s.
- **Verify:** rapid double tap on "No Response" logs exactly one stop; queue holds one item; next stop's chips become tappable after the cooldown.

### 6.2 Visited stops come back in the next Optimize
- **Problem:** only quick-log updates `loc.visitdate` in memory. "Log visit ✓", the row "Log" link, the popup "Visit Details" and the done toggle only set `stop.done` on the route. A second Optimize in the same session (or after a reload, before the form pipeline updates the sheet) proposes the same houses again. Quick-log's in-memory update is also lost on reload.
- **Fix:** a local visit ledger in localStorage `jowla-local-visits` = `{ "<db>:<rowid>": "<ISO date>" }`. Write to it from `markStopDone` and `quickLog`; remove the entry on Undo. On data load ([map.js](map.js) `initialiseMap`), merge it in: if the sheet's `visitdate` is older than the ledger date (or empty), use the ledger date. Prune entries older than 30 days or once the sheet catches up. `getStopsInBounds` then excludes them with no other change.
- **Verify:** log a stop via the form, Optimize again: it is not offered; reload and Optimize: still not offered; Undo: offered again; ledger entry disappears once the sheet shows a newer date.

### 6.3 Quick-log real Undo window
- **Problem:** Undo after quick-log only un-marks the stop locally; the form submission is already sent and cannot be withdrawn (handoff item 3).
- **Fix:** hold new quick-log items in the queue with `sendAfter = now + 7 s` (matches the action toast). `flushQueue` skips items not yet due and re-runs via `setTimeout`. Undo removes the item from the queue (if unsent), reverts `loc.visitcode/visitdate` and the 6.2 ledger entry. Items already sent: toast "Already submitted: use Visit Details to correct".
- **Verify:** tap a chip then Undo within 7 s: nothing is submitted (Network tab); without Undo: one GET after ~7 s; offline items still queue and flush.

### 6.4 ETAs ignore progress
- **Problem:** `showRoutePanel` ([optimize-route.js](optimize-route.js) ~701) computes every ETA from `Date.now()` starting at stop 1, so halfway through a route the times are wrong (done stops still count, next stop's ETA assumes you are at the start). The header "ends at" has the same flaw.
- **Fix:** compute ETAs from now starting at the first undone stop: its travel leg is unknown, so use its `legSecs` entry as an estimate (or 0 if the previous stop is done and you are presumably there), then add legs + `AVG_VISIT_MINS` for the remaining undone stops and the end leg. Done rows show "✓" instead of a time. Recompute in `updateDoneUi` (not only on full render) and once a minute while the sheet is visible.
- **Verify:** mark 3 stops done: next stop's ETA is ~now + leg, end time shrinks accordingly; undo restores.

### 6.5 Optimize replaces a route in progress; "Continue from here"
- **Problem:** tapping Optimize with an active route discards it (and its done state) without asking.
- **Fix:** if `currentRoute` has undone stops, show a small choice sheet: "Re-plan remaining N stops from here" (reroute only the undone stops from current GPS, keeping done state; reuses `requestRoute` with `old.stops.filter(!done)` and the current end) / "New route" / Cancel. When all stops are done, the primary area shows "Find more stops" which runs a normal Optimize (done stops are already excluded by 6.2).
- **Verify:** mid-route Optimize shows the choice; "Re-plan" keeps done rows and reorders the rest from the current position; "New route" behaves as today.

### 6.6 Data load failure shows a blank page
- **Problem:** `initialiseMap` ([map.js](map.js) ~57) creates the map only inside the `$.getJSON` success callback and has no error handler. A failed Sheets fetch with no cache leaves a blank screen with no message; on a slow network the user stares at nothing while ~45k rows download.
- **Fix:** create the map immediately (centered on the last viewport, stored in localStorage `jowla-last-view`, else the default), show a "Loading stops…" toast/spinner, then fetch data. On failure: error toast with a "Retry" action. Keep the offline toast when served from cache.
- **Verify:** DevTools block `sheets.googleapis.com`: map shows, error + Retry appear, Retry works after unblocking; normal load shows the map before the markers.

### 6.7 Stale custom-start UI text and dead code
- **Problem:** "Set as start" was removed from the popup in 0.13.0, but Route settings still says "GPS (or tap a pin → “Set as start”)" ([optimize-route.js](optimize-route.js) ~565), `setRouteStart` is still exported, and an old `opts.customStart` saved by an earlier version keeps silently overriding GPS. `updateDoneUi` also runs twice per render (`showRoutePanel` and `renderRoute`).
- **Fix:** settings show "Start: your location" (or the saved custom start with "clear" if one exists); remove `setRouteStart`/`window.setRouteStart` and `__pendingStart`'s start role (rename to `__popupLoc`); drop the duplicate `updateDoneUi` call. 6.22 later reintroduces a start choice via saved places.
- **Verify:** no "Set as start" text anywhere; an old saved custom start can be cleared; route renders once.

### 6.8 "More than N days" filter drops never-visited stops (owner decision)
- **Problem:** in `matchesFilters` ([map.js](map.js) ~128), Visited = "More than 30/90/180 days" returns false for rows with no `visitdate`, so stops never visited are hidden by a filter meant to show "not visited recently". Unparseable dates pass every filter.
- **Decision needed:** should "More than N days" include never-visited stops? Recommended: yes (it means "not visited in the last N days"). If yes, change the empty-date branch; unparseable dates treated as never visited. Check index.html's original semantics match.
- **Verify:** counts for each Visited option: "More than 30 days" ≥ "Not yet visited".

### 6.9 Precompute row fields + debounce filters
- **Problem:** every filter pass and every keystroke in "Name contains" re-runs `toLowerCase()` on names/status and `new Date(visitdate)` for ~45k rows; `getStopsInBounds` allocates a `google.maps.LatLng` per row.
- **Fix:** at load, store `loc._name` (lowercase), `loc._sts` (lowercase), `loc._visitMs` (parsed once, NaN → null). Use them in `matchesFilters` and `getStopsInBounds` (numeric bounds compare instead of `LatLng`). Debounce the name input's count by 200 ms. Update `_visitMs` wherever `visitdate` changes (quick-log, 6.2 ledger).
- **Verify:** typing in the name field stays smooth on a phone (Performance panel: each keystroke < 16 ms after debounce); counts unchanged vs before.

### 6.10 Marker rendering at 45k rows  [DONE 0.21.0, merged to main; needs phone check, revert the commit if broken]
- **Problem:** `applyFilters` destroys and recreates every marker (`clearMarkers` + `setLocations`), creates a new InfoWindow each time, and uses `google.maps.Marker`, which Google deprecated in Feb 2024 in favor of `AdvancedMarkerElement`. With "All" filters this is tens of thousands of DOM/canvas markers: slow first paint and filter apply, high memory on phones.
- **Fix:** switch to `AdvancedMarkerElement` (needs a Map ID; add `mapId` to config, load `marker` library) with the existing paddle icons as `<img>` content, plus `@googlemaps/markerclusterer` (self-host in `vendor/`, add to SW shell) so zoomed-out views show cluster bubbles. Create markers once at load, keyed by `db:rowid`; filters only add/remove from the clusterer. One shared InfoWindow. Route numbered markers and start/end markers move to Advanced Markers too (same zIndex rules).
- **Verify:** "All" filters load and pan smoothly on a mid-range phone; filter apply < 1 s; popup, Visit Details and route markers unchanged; fitBounds still works (the `count < 2000` guard can go).

### 6.11 Fewer Routes API calls per Optimize
- **Problem:** the fit-to-time loop ([optimize-route.js](optimize-route.js) ~216) can call the Routes API 3 times per Optimize (each billed as an advanced request), and can still end over the target after the 3rd try.
- **Fix:** before the first call, trim candidates with a cheap estimate: nearest-neighbour tour length from haversine × 1.3 (detour factor) ÷ mode speed (walk 4.5 km/h, drive 30 km/h) + 3 min per stop + return leg; keep the largest prefix that fits `targetMins`. Then call once; only loop if the real total is > 10% over. Show "~N min (over target)" if it still does not fit after the loop.
- **Verify:** log calls per Optimize over 10 runs in different areas: mostly 1; totals still within target.

### 6.12 Service worker update prompt; keep offline data across deploys
- **Problem:** stale-while-revalidate means a deploy needs "reload twice", and `DATA_CACHE` is named with `CACHE_VERSION`, so every deploy deletes the cached sheet data (offline after an update = no data).
- **Fix:** make the data cache name unversioned (`jowla-data`) and keep it in `activate`. In the page, listen for `registration.waiting`/`updatefound` and show a toast "New version available" with a "Reload" action that posts `SKIP_WAITING` and reloads on `controllerchange`; remove the unconditional `skipWaiting()` on install.
- **Verify:** deploy a version bump: toast appears on next visit, Reload shows the new version once; go offline after the update: data still loads from cache.

### 6.13 Refresh sheet data without reloading
- **Problem:** data loads once per page load; the installed PWA can stay open all day, so visits logged by others (or the form pipeline catching up) never show.
- **Fix:** "Refresh data" button in Route settings, and an automatic refresh on `visibilitychange` when the last load is > 30 min old (silent, only when online). Refresh re-runs the fetch, rebuilds `locations` (merging the 6.2 ledger), re-applies current filters without clearing the route, and keeps the viewport.
- **Verify:** change a test row in a sheet copy, tap Refresh: the marker/popup updates; route and done state are untouched.

### 6.14 Offline route list before Maps loads (handoff item 5)
- Render the saved route sheet from localStorage before the Maps JS API loads: split `showRoutePanel` so list/ETA/nav-link rendering does not touch `google` (only polyline/markers do), call it early from a small boot script, and attach map overlays when `initialiseMap` runs. If Maps fails to load (offline), keep the list and toast "Map unavailable offline; route list still works".
- **Verify:** DevTools Offline + reload with a saved route: list, Go links, Log and done toggles work; going online draws the map overlays.

### 6.15 One config + one version string (handoff item 6)
- **Problem:** the API key is duplicated in [map.js](map.js), [optimize-route.js](optimize-route.js) and [map.html](map.html); the sheet ID/range and the form URL/`ENTRY` ids are hard-coded; the version lives in `APP_VERSION`, nine `?v=` strings and `CACHE_VERSION`.
- **Fix:** move `apiKey`, `sheetId`, `sheetRange`, `formUrl`, `entry`, `mapId` and `version` into [config.js](config.js). Load the Maps script dynamically from config (no key in HTML). Add `tools/bump-version.js` (Node, no deps) that rewrites `config.js` version, every `?v=` in the HTML files and `CACHE_VERSION` in sw.js, and prepends a CHANGELOG heading. Update the release steps in the handoff and README.
- **Verify:** `grep` finds the key and version in one place each (plus generated `?v=`); `node tools/bump-version.js 0.19.0` produces a clean diff.

### 6.16 Remove jQuery
- jQuery 3.1.1 is used only for `$.getJSON` and `$.urlParam`, and that version has published CVEs (CVE-2019-11358, CVE-2020-11022/11023; not reachable from our usage, but it is dead weight in the shell cache). Replace with `fetch` and `URLSearchParams` (keep `parseCityParam` for the old `City==='X'` format), delete `vendor/jquery-3.1.1.min.js` and its SW/HTML references, and check index.html for other jQuery use first.
- **Verify:** filters via URL still work for old bookmark formats; no `$` references remain; offline shell still loads.

### 6.17 Unit tests for pure logic + CI
- **Fix:** move pure functions into node-loadable modules with the same UMD pattern as [segments.js](segments.js): `matchesFilters`/`parseCityParam`/`filtersToQuery` (filters.js), `findClusters` + `haversine` (geo.js), `buildFormBody` (already pure), the 6.11 estimator and the 6.4 ETA calculation. Add tests in `tests/` with synthetic data only (no real names or coordinates), a `tests/run.js` that runs them all, and a GitHub Actions workflow running `node --check` on every JS file plus the tests on push/PR.
- **Verify:** CI green on `main`; breaking a filter rule fails a test.

### 6.18 Shared city list for index.html
- index.html has a hard-coded list of ~50 cities while the map derives its list from the data, so they drift. Have index.html build its City select from the cached Sheets response (same URL as map.js, served by the SW data cache) with the static list as a fallback until data arrives; keep the selected value from `jowla-filters`.
- **Verify:** a city present in the data but not in the old list appears on both pages.

### 6.19 Travel mode from stop spacing
- `isDenseCluster` ([optimize-route.js](optimize-route.js) ~401) measures each stop's distance from the *start*, so optimizing a tight cluster you are driving to from 5 km away always picks DRIVE, and a spread-out set near your car can pick WALK. Decide from the median nearest-neighbour distance between the stops (walk if < 250 m and the cluster's diameter < 1.5 km), with a "Travel mode: Auto / Walk / Drive" setting to override.
- **Verify:** the cluster-from-afar case picks WALK; the override is respected and persisted.

### 6.20 Cluster empty state mentions active filters (handoff item 7)
- When no clusters are found and `currentFilters` has any value, the message says which filters are on (e.g. "Filters: City, Visited") with a "Clear filters" button; also mention the recent-visit window from Route settings.

### 6.21 Real PWA icons (handoff item 6)
- Replace the placeholder icons in `icons/` with a designed set (192, 512, 512 maskable with safe zone, 180 apple-touch); check the maskable one in Chrome's manifest preview.

### 6.22 Saved places for start/end (handoff item 8)
- Route settings "Places": save the current location or a searched address (reuse the end-picker search) under a name (Home, Masjid…), stored in localStorage `jowla-places`. Start = "My location" / a saved place; End = "Back to start" / a saved place / search. Feeds `optimizeCurrentView` (start) and `rerouteWithEnd` (end). Never commit real places to the repo.
- **Verify:** pick a saved start: route starts there; saved end: route ends there and nav links end there; deleting a place falls back to GPS / round trip.

### 6.23 Walk/drive path coloring
- Still deferred (see Step 7). Revisit only if 6.19 leads to per-leg modes.

### Ongoing (Cloud Console, owner)
- Besides HTTP-referrer restrictions, set **API restrictions** per key (Maps key: Maps JavaScript, Routes, Places (New), Geocoding; Sheets key: Sheets only) and a **daily quota cap** on the Routes API so a leaked key cannot run up a bill.

## Future improvements (backlog, collected 0.12.0)

### From live-app usage (DONE 0.13.0; owner must fill config.js syncUrl/syncToken after deploying Code.gs)
1. **Cluster list: drop the name.** Suggested clusters should not show a stop/street name; show only count and spread (e.g. "12 stops · 0.3 km across"). (`cluster.js` / suggest sheet markup)
2. **Google segment 1 missing.** With Google Maps as the preferred app only "Segment 2" shows. Likely the primary "Start in Google Maps" button is rendered in `#route-primary` (hidden/covered in the sheet body) while the body list skips index 0 (`prim.forEach` with `idx > 0`). Show segment 1 in the body too, or make the primary visible in every sheet state; verify with 1, 10 and 16+ stops.
3. **Zero-setup for non-technical users.** The user will not have a sheet URL or token. Quick-log must work with one tap: bake `WRITE_URL` and the shared token into the deployment (token held in a config the owner sets once, not typed by the user), or move auth server-side (Apps Script restricted to the app's origin/user). Remove "Sheet sync" from the user-facing settings (keep an owner-only/advanced section); if sync is not configured, hide quick-log buttons rather than asking for setup.
4. **Round trip end is not honoured in Apple Maps.** With the default end (= start) Apple launches with the last visited stop as its final destination. The Apple/Google links must append the end point (start for a round trip) as the final destination; check `buildAppleMapsSegments` receives `navStops` and that `route.end` exists for routes persisted before 0.12.0 (old routes have no `end`, so they fall back to the last stop). Also confirm per-row "Go" and the Next pill are unaffected.
5. **Marker popup clutter.** Keep only "Navigate" (opens Google Maps by default, or Apple Maps if chosen in settings) and "Visit Details". Remove "Open in other app", "Set as start" and "Set as end" from the popup.
6. **End defaults to start.** Default end = start point (round trip) everywhere, including after clearing. No end picker in the popup (see 7).
7. **Set a different end from the ordered list.** Remove "Set as start/end" from the popup; add a per-row control in the route sheet ("Set as end") that makes that stop (or a chosen stop) the route end and re-optimizes/recomputes, with a "Reset to start" action. The end stop is then excluded from the visit list or shown as the final row.
8. **Filter sheet close "×" too small.** Make the in-map filter close button at least 44x44px with a larger glyph (`#fs-close` in `map.css`).

### Next round (DONE 0.14.0; verify on phone)
1. **Declutter ordered-list rows.** Each row should be: done toggle, number, ETA + name, and one action. Remove the per-row "Google/Apple" alt link (`a.go.alt`, `nb.other`), the per-row "End here" button (`.end-btn`), and rename the per-row "Visit" link to "Log". Keep the primary "Go" link only if it is still wanted after the button cleanup; otherwise rely on the Go pill / Start button.
2. **One "Set end point" button at the bottom of the list** (replaces per-row End here). Default end = start (round trip, shown as "End: back at start"). Tapping the button opens a small picker listing the stops (or "Choose on map") so the user can pick a different final stop; then re-optimize via `rerouteWithEnd(idx)`. Keep "Reset: return to start" when a custom end is set. Hide the button when only one stop remains.
3. **Google segment 2 loads forever / does not carry over.** In `buildGoogleMapsSegments` segment N>1 uses the previous segment's last stop as `origin=lat,lng`; Google Maps (esp. the app) can hang or refuse to start navigation with an explicit coordinate origin that is not the user's location. Fix options: omit `origin` for segments after the first so Google uses "Your location" (the user is at the end of the previous segment), keep `waypoints` capped at 9, and make sure the final destination is the route end, not a duplicated stop. Also verify URL encoding of `|` in `waypoints` (use `encodeURIComponent` / `%7C`) and that the segment has at most 9 waypoints plus destination. Test segment 2 on Android Google Maps app and iOS.
4. **Apple segment 2 repeats the last stop before the end point.** `buildAppleMapsSegments` overlaps by one stop (`remaining.slice(chunk.length - 1)`), so the chunk boundary stop becomes both the previous segment's destination and the next segment's first waypoint/source; with the end point appended as the last "stop" the final chunk also lists the last real stop twice (as a waypoint and again as the boundary). Fix: segment N>1 uses `source` = previous destination and must not list that stop again as a waypoint; dedupe consecutive identical coordinates in every URL; add a unit check (Node) for 1, 15, 16, 30, 31 stops, with and without an end point, asserting no duplicate consecutive points and that the last segment ends at the end point. Apply the same overlap logic check to the Google builder.
5. Add a lightweight Node test script (`tests/segments.test.js`) for both segment builders so these regressions are caught without a phone.

### Round 3 (DONE 0.15.0 except item 5 Apple "Steps": documented in the tour, needs iPhone test; address search needs Places/Geocoding enabled on the Maps key)
1. **Segment buttons side by side.** Replace the stacked full-width segment buttons with a compact grid: one row per app (label "Google Maps" / "Apple Maps") and a flex-wrap row of small buttons "1", "2", "3"... (each opens that segment; tooltip/aria "Stops a-b"). Single-segment routes show one button per app. Preferred app first. Files: `optimize-route.js` (`showRoutePanel`), `map.css`.
2. **End point by address.** "Set a different end point…" opens an input (not a stop list) where the user types an address/place. Resolve with the Maps JS `google.maps.Geocoder` (or Places Autocomplete, restricted to the current region and loaded with the existing key; check the free tier and that Places/Geocoding is enabled on the key) and show suggestions. On selection, store `route.end = {lat, lng, name}` (not a stop; reuse the 0.12.0 end-row/nav-URL path via `end` and `navStops`) and re-run `requestRoute` with that destination. Optional shortcuts: "Use my current location" and recent ends saved in localStorage. Keep "Reset: return to start". Remove the stop picker (`#end-picker`, `rerouteWithEnd(idx)` becomes `rerouteWithEnd(endPoint|null)`).
3. **Optimize button as an icon.** Replace the "Optimize" pill (`#optimize-fab`) with a round icon FAB (route/sparkle/play glyph or inline SVG) matching the other FABs, with `aria-label` and `title` "Optimize nearby"; keep the busy state as a spinner. The "Optimize" text button inside Route settings stays.
4. **First-time walkthrough tour.** Short coach-mark tour shown once (localStorage `jowla-tour-done`), with Next/Skip and a "Replay tour" button in Route settings: (1) filters FAB, (2) suggest clusters, (3) optimize icon, (4) route sheet: Go / Log / done toggle, (5) end point and maps app choice. Implement as small `tour.js` (no deps): dimmed overlay with a spotlight around the target element, tooltip card, 44px buttons, works at 390px, re-positions on resize. Mark done on finish or skip.
5. **Apple Maps launch shows "Steps" instead of "Go".** Apple Maps opens the route overview with a Steps button rather than starting navigation. Investigate the URL: for single-destination links use `https://maps.apple.com/?daddr=LAT,LNG&dirflg=d` (already used for Go); for multi-stop `maps.apple.com/directions` links Apple shows the overview and the user must tap Go. Options: (a) accept and tell the user in the tour/tooltip, (b) try `http://maps.apple.com/?saddr=Current+Location&daddr=...&dirflg=d` or the `maps://` scheme on Apple devices, (c) for the Go pill and per-row Go use the single-stop link so navigation starts directly, reserving multi-stop links for the segment buttons. Test on iPhone before choosing.

### Round 4 (DONE 0.15.1-0.17.0; Apple fix = drop fixed `source`, confirm on phone)
Note: Places and Geocoding are confirmed enabled on the Maps key, so the address end point should work; verify it on the phone. Screenshots received and reviewed (findings added under each item).

1. **Apple Maps landing screen.** Screenshot findings: Apple opens a "Directions" overview with start and end both set to the same street address (so the round trip end now works), "12 stops", 28 min / 7.1 mi, and only a **Steps** button. Apple Maps does not offer a Go/start button for multi-stop routes, so this is Apple's behavior, not a bug in our URL; there is no URL fix. Decision: use single-stop `daddr` links for anything that should start turn-by-turn (Go pill, row Go, Apple "Start" primary = first stop), and relabel multi-stop Apple segment buttons "Overview" with the tour note "tap Steps". Also check why the overview says 12 stops when the route has 15 (segment boundary or deduped points). Capture what Apple Maps shows after launching a route (screenshots to be reviewed). Goal: user lands ready to navigate. Test URL variants on iPhone: `https://maps.apple.com/?saddr=Current%20Location&daddr=LAT,LNG&dirflg=d` (single stop), `maps://?...`, and multi-stop `directions?...&waypoint=` forms; compare whether each shows Go or only Steps. Per-row/pill Go should use whichever form starts navigation directly; segment buttons keep multi-stop links and the tour/tooltip says to tap Go.
2. **Google Maps segment 2 loads forever.** Screenshot confirms the Google Maps iOS app stuck on "Loading..." with an empty bottom sheet and a blue my-location dot (it never resolved the route; the origin is omitted so it waits for/cannot use location, or the waypoint encoding is rejected). Prefer testing first: segment 2 with an explicit `origin=LAT,LNG` of the previous destination plus raw `lat,lng` waypoints joined by `|`. Still reproduces after 0.14.0 (screenshot to be reviewed). Hypotheses to test, one at a time on Android and iOS: (a) the app cannot resolve "Your location" origin when `origin` is omitted, so pass the previous segment's destination as `origin` again but as `origin=LAT,LNG` with no `origin_place_id` and without `&waypoints` pipes encoded twice (check `%7C` vs literal `|`; the 0.14.0 change encodes each waypoint with `encodeURIComponent`, which turns the comma into `%2C` and may break parsing, so try raw `lat,lng`); (b) lower waypoints per segment from 9 to 8 or use `dir/LAT,LNG/LAT,LNG/...` path-style URLs for segments; (c) open segment 2 in the browser vs app to isolate. Add the winning format to `tests/segments.test.js`.
3. **Route sheet collapses after switching apps.** Screenshots confirm: before leaving, the sheet is half open with the stop list; on returning it is at peek (map showing, list hidden). Also note the Safari bottom toolbar overlaps the bottom of the half-open sheet, so add bottom padding/`env(safe-area-inset-bottom)` and size the sheet with `dvh` so the last rows are not covered. Returning to the Jowla map forces the sheet to `peek` (the `visibilitychange` handler in `optimize-route.js` calls `setSheet('peek')` and `updateDoneUi` rebuilds content). The sheet must stay exactly as it was: remove the forced `peek`, persist sheet state (`peek/half/full`) and scroll position in memory and `sessionStorage`, restore on `visibilitychange`/`pageshow`, and make sure a page reload by the OS (Safari/Android discarding the tab) restores the same state via `restoreLastRoute`. Also keep the open filter/cluster sheets as they were. Verify: open full sheet, switch to Maps and back, sheet height and scroll unchanged.
4. **Verify address end point** on the phone now that Places/Geocoding are enabled: autocomplete suggestions appear above the sheet (`.pac-container` z-index), choosing one re-optimizes, reset works.

### Round 5 (item 1 DONE 0.16.1 via Places API (New); item 2 done)
1. **End point search fails.** Screenshot: typing in "Set a different end point" shows Google's dialog "This page can't load Google Maps correctly. Do you own this website?" (the Places Autocomplete request is rejected, so no suggestions). The map itself loads, so the key works for Maps JS but not for Places. Check in Google Cloud Console for the key used in `map.html`: (a) API restrictions include **Maps JavaScript API and Places API** (the "Places API" legacy service used by `google.maps.places.Autocomplete`; if only "Places API (New)" is enabled, the legacy widget fails); (b) HTTP referrer restrictions include `https://furqankhan123.github.io/*`; (c) billing is enabled on the project. Code side: stop relying on the widget alone: on error (`gm_authFailure` / no suggestions) fall back to the Geocoder "Set end" button, and show a toast "Address search unavailable"; consider switching to the Places (New) `PlaceAutocompleteElement` or the Geocoding API only. Also make the picker usable with the keyboard open (scroll the input into view, the dialog covered the field).
2. **Privacy: keep personal addresses out of the repo.** The street address seen in the Apple Maps screenshot was written into `PLAN.md` by mistake. It was removed from the file and from git history (history rewritten and force-pushed to `main` and the working branch). Rule going forward: never put real addresses, names or coordinates from screenshots into the repo, docs or commit messages. Old commit SHAs may stay reachable on GitHub until GitHub garbage-collects; to purge them immediately, contact GitHub Support or delete and recreate the repository.

## Suggested workflow once live
1. Open the map and tap **Optimize** (or set a custom start first).
2. Tap **Go: N. Name** and follow the route.
3. Tap **Log visit ✓**; the form opens and the stop is marked done.
4. Return to the map; the next **Go** button is ready. Undo from the toast if needed.

## Future integration notes
- The feature is client-side only and reuses the already-loaded `locations` array, so it works with the current sheetrock / Sheets API loading path.
- If the map later moves to a different data source, only the location objects need to keep `latitude`, `longtitude`, `visitdate`, and `name`/`address`.
- API key should remain restricted by HTTP referrer for security.
