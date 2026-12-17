/**
 * Optimize View: uses only the currently visible (filtered) markers,
 * limited to the map viewport, starting from GPS.
 */

const AVG_VISIT_MINS = 3;
const MAX_STOPS = 15;
const BOUNDS_MARGIN = 0.15;
const STORAGE_KEY = 'jowla-optimize-settings';
const ROUTE_KEY = 'jowla-last-route';
const ROUTE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const MAX_FIT_ITERATIONS = 3;

// User-adjustable settings (persisted)
const opts = { recentDays: 180, includeRecent: false, returnTime: '', noLimit: false, customStart: null, defaultEnd: null, travelPref: 'DRIVE', stopChoice: 'nearest', fewerUturns: false };
try {
  Object.assign(opts, JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'));
} catch (e) {}
function saveOpts() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(opts)); } catch (e) {}
}
// The fixed "Target time" setting was replaced by the per-route "Back by" time (0.28.0).
if ('targetMins' in opts) { delete opts.targetMins; saveOpts(); }
// Minute budget and return deadline for the route being optimized, set by the start-route prompt.
let runTarget = { mins: null, by: null };
// One-time: the default travel mode changed from Auto to Drive (saved settings still held 'auto').
if (opts.travelDefault !== 2) { opts.travelPref = 'DRIVE'; opts.travelDefault = 2; saveOpts(); }
const API_KEY = window.JOWLA_CONFIG.apiKey;


let currentPolyline = null;
let routeMarkers = [];
let startMarker = null;
let mapRef = null;

/* Saved places (this browser only, never committed): [{id, name, lat, lng}] */
const PLACES_KEY = 'jowla-places';
function readPlaces() {
  try { const p = JSON.parse(localStorage.getItem(PLACES_KEY) || '[]'); return Array.isArray(p) ? p : []; } catch (e) { return []; }
}
function writePlaces(p) { try { localStorage.setItem(PLACES_KEY, JSON.stringify(p)); } catch (e) {} }
function addPlace(name, lat, lng) {
  name = (name || '').trim();
  if (!name) { showToast('Give the place a name first', { type: 'error' }); return false; }
  const p = readPlaces();
  p.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name, lat, lng });
  writePlaces(p);
  showToast('Saved place: ' + name);
  return true;
}
function deletePlace(id) {
  writePlaces(readPlaces().filter((x) => x.id !== id));
  // Falling back to GPS / round trip when the active start or end is deleted.
  if (opts.customStart && opts.customStart.placeId === id) { opts.customStart = null; drawStartMarker(); }
  if (opts.defaultEnd && opts.defaultEnd.placeId === id) { opts.defaultEnd = null; }
  saveOpts();
}
function geocodeAddress(q) {
  return new Promise((resolve, reject) => {
    if (!window.google || !google.maps) { reject(new Error('Maps unavailable')); return; }
    new google.maps.Geocoder().geocode({ address: q }, (res, status) => {
      if (status === 'OK' && res && res[0]) {
        const l = res[0].geometry.location;
        resolve({ lat: l.lat(), lng: l.lng() });
      } else reject(new Error('Address not found'));
    });
  });
}
function endFromOpts() {
  const e = opts.defaultEnd;
  return e ? { lat: e.lat, lng: e.lng, name: e.name } : null;
}

function clearRouteStart() {
  opts.customStart = null;
  saveOpts();
  drawStartMarker();
  refreshSettingsUi();
}
function drawStartMarker() {
  if (startMarker) { startMarker.map = null; startMarker = null; }
  if (!opts.customStart || !mapRef) return;
  startMarker = makeDotMarker(mapRef, { lat: opts.customStart.lat, lng: opts.customStart.lng },
    { color: '#34a853', size: 26, text: 'S', zIndex: 2000, title: 'Route start: ' + opts.customStart.name });
}

/** Route stop = the stop's original status pin (same image as the normal map pin) with a small order-number chip.
    Falls back to the green numbered dot when the row has no pin code. */
function makeRouteStopContent(stop, n) {
  // Routes saved before the pin code was stored: look it up from the loaded sheet rows.
  let code = stop.marker;
  if (!code) { const l = (window.locations || []).find((x) => sameStop(x, stop)); code = l && l.marker; }
  const url = window.pinIconUrl ? window.pinIconUrl(code) : '';
  const wrap = document.createElement('div');
  if (!url) {
    wrap.style.cssText = 'width:28px;height:28px;border-radius:50%;box-sizing:border-box;border:2px solid #fff;background:#137333;color:#fff;' +
      'font:bold 12px/1 sans-serif;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,.45);transform:translateY(50%);';
    wrap.textContent = String(n);
    return wrap;
  }
  wrap.style.cssText = 'position:relative;width:40px;height:40px;';
  const img = document.createElement('img');
  img.src = url; img.alt = ''; img.width = 40; img.height = 40; img.decoding = 'sync'; img.style.display = 'block';
  const chip = document.createElement('div');
  chip.textContent = String(n);
  chip.style.cssText = 'position:absolute;top:-6px;right:-8px;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;' +
    'background:#137333;color:#fff;border:1.5px solid #fff;font:bold 11px/15px sans-serif;text-align:center;box-shadow:0 1px 2px rgba(0,0,0,.5);';
  wrap.appendChild(img);
  wrap.appendChild(chip);
  return wrap;
}
function drawNumberedMarkers(map, ordered) {
  routeMarkers.forEach((m) => { m.map = null; });
  routeMarkers = ordered.map((s, i) => {
    const m = new google.maps.marker.AdvancedMarkerElement({
      map, position: { lat: s.latitude, lng: s.longtitude }, content: makeRouteStopContent(s, i + 1),
      zIndex: 5000 + i, title: (window.titleCase ? titleCase(s.name) : s.name) || '', gmpClickable: true
    });
    // Same popup as a normal pin; use the full sheet row (comments, last visit) when it is loaded.
    m.addEventListener('gmp-click', () => {
      const full = (window.locations || []).find((x) => sameStop(x, s)) || s;
      if (window.showStopPopup) window.showStopPopup(map, full, m);
    });
    return m;
  });
  applyPinVisibility();
}

let hideOtherPins = true;
window.pinsHiddenForRoute = () => !!(currentRoute && hideOtherPins);
/** While a route is shown the other pins (and cluster bubbles) are removed so route numbers stay readable. */
function applyPinVisibility() {
  if (!mapRef || !window.setLocations) return;
  if (currentRoute && hideOtherPins) { if (window.clusterer) window.clusterer.clearMarkers(); }
  else setLocations(mapRef, window.visibleLocations || window.locations || [], true);
}

function clearRouteOverlays() {
  routeMarkers.forEach((m) => { m.map = null; });
  routeMarkers = [];
  if (currentPolyline) { currentPolyline.setMap(null); currentPolyline = null; }
}

function setPinsToggleLabel() {
  const b = document.getElementById('toggle-pins');
  if (b) b.textContent = hideOtherPins ? 'Show all pins' : 'Hide other pins';
}

const APP_VERSION = window.JOWLA_CONFIG.version;

let toastTimer = null;
function showToast(msg, o) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  const act = o && o.action;
  if (act) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = act.label;
    b.addEventListener('click', () => { el.className = ''; act.onClick(); });
    el.appendChild(b);
  }
  el.className = 'show' + (o && o.type === 'error' ? ' error' : '') + (act ? ' has-action' : '');
  clearTimeout(toastTimer);
  if (!(o && o.sticky)) toastTimer = setTimeout(() => { el.className = ''; }, act ? 7000 : 4000);
}
window.showToast = showToast;
window.hideToast = function () { const el = document.getElementById('toast'); if (el) el.className = ''; clearTimeout(toastTimer); };

let optimizing = false;
function setBusy(b) {
  optimizing = b;
  [document.getElementById('optimize-fab'), document.getElementById('opt-rerun')].forEach((btn) => {
    if (!btn) return;
    btn.disabled = b;
    btn.classList.toggle('busy', b);
    if (btn.id === 'opt-rerun') btn.textContent = b ? 'Optimizing…' : 'Optimize';
  });
}

function addOptimizeControl(map) {
  mapRef = map;
  const fab = document.getElementById('optimize-fab');
  if (fab) fab.addEventListener('click', () => optimizeCurrentView(map));
  document.body.classList.add('no-sheet');
  drawStartMarker();
  restoreLastRoute(map);
}

let skipReplanPrompt = false;
let skipStartPrompt = false;
function optimizeCurrentView(map, override) {
  if (optimizing) return;
  if (!skipReplanPrompt && currentRoute && currentRoute.stops.some((x) => !x.done)) {
    askReplan(map, override);
    return;
  }
  skipReplanPrompt = false;
  if (!skipStartPrompt) { askRouteStart(map, override); return; }
  skipStartPrompt = false;
  const bounds = override ? override.bounds : map.getBounds();
  if (!bounds) {
    showToast('Map not ready yet', { type: 'error' });
    return;
  }
  setBusy(true);

  const ne = bounds.getNorthEast();
  const sw = bounds.getSouthWest();
  const margin = override ? 0.3 : BOUNDS_MARGIN;
  const latSpan = (ne.lat() - sw.lat()) * margin;
  const lngSpan = (ne.lng() - sw.lng()) * margin;
  const expanded = new google.maps.LatLngBounds(
    new google.maps.LatLng(sw.lat() - latSpan, sw.lng() - lngSpan),
    new google.maps.LatLng(ne.lat() + latSpan, ne.lng() + lngSpan)
  );

  // Use only the filtered set that is currently displayed
  const source = override ? override.source : (window.visibleLocations || window.locations || []);
  const run = (start) => runOptimization(map, start, expanded, source)
    .catch((e) => showToast('Optimize failed: ' + e.message, { type: 'error' }))
    .finally(() => setBusy(false));
  const fallback = () => {
    const center = map.getCenter();
    showToast('Using map center — location unavailable');
    run({ lat: center.lat(), lng: center.lng(), src: 'map center' });
  };

  if (opts.customStart) {
    run({ lat: opts.customStart.lat, lng: opts.customStart.lng, src: opts.customStart.name || 'custom start' });
  } else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => run({
        lat: pos.coords.latitude, lng: pos.coords.longitude, src: 'GPS',
        heading: (pos.coords.heading != null && !isNaN(pos.coords.heading) && pos.coords.speed > 2) ? Math.round(pos.coords.heading) % 360 : null
      }),
      fallback,
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  } else {
    fallback();
  }
}

function dedupeByLatLng(arr) {
  const seen = new Set();
  return arr.filter(loc => {
    if (!loc.latitude || !loc.longtitude) return false;
    const key = Math.round(loc.latitude * 10000) + ',' + Math.round(loc.longtitude * 10000);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function getStopsInBounds(bounds, allLocations) {
  if (!allLocations || !allLocations.length) return [];

  const now = Date.now();
  const ne = bounds.getNorthEast(), sw = bounds.getSouthWest();
  const north = ne.lat(), south = sw.lat(), east = ne.lng(), west = sw.lng();
  return allLocations.filter((loc) => {
    if (!loc.latitude || !loc.longtitude) return false;
    if (isDoNotVisit(loc)) return false;
    if (loc.latitude < south || loc.latitude > north) return false;
    if (west <= east ? (loc.longtitude < west || loc.longtitude > east) : (loc.longtitude < west && loc.longtitude > east)) return false;
    if (!opts.includeRecent) {
      const ms = loc._visitMs !== undefined ? loc._visitMs : (loc.visitdate ? new Date(loc.visitdate).getTime() : NaN);
      if (ms != null && !isNaN(ms) && (now - ms) / 864e5 < opts.recentDays) return false;
    }
    return true;
  });
}

async function runOptimization(map, start, bounds, source) {
  const targetMins = runTarget.mins;
  const endPt = endFromOpts();
  let candidates = getStopsInBounds(bounds, source);
  candidates = candidates
    .map(loc => ({
      ...loc,
      dist: haversine(start, { lat: loc.latitude, lng: loc.longtitude })
    }))
    .map(loc => { loc.rank = loc._auto ? loc.dist * 3 + 0.3 : loc.dist; return loc; })
    .sort((a, b) => a.rank - b.rank);
  candidates = dedupeByLatLng(candidates);
  if (opts.stopChoice === 'best' && candidates.length > 2) {
    const mode0 = pickTravelMode(candidates.slice(0, MAX_STOPS), opts.travelPref);
    const best = bestStopSet(start, candidates.filter((c) => !c._auto || candidates.length < MAX_STOPS * 2), mode0, targetMins, MAX_STOPS, AVG_VISIT_MINS, endPt);
    if (best && best.stops.length >= 2) {
      candidates = best.stops.slice().sort((a, b) => a.dist - b.dist);
      if (best.label !== 'Nearest') showToast(best.label + ' (~' + best.mins + ' min)');
    }
  }
  candidates = candidates.slice(0, MAX_STOPS);

  if (candidates.length < 2) {
    showToast('Not enough eligible stops in the current filtered view.', { type: 'error' });
    return;
  }

  // Fit-to-duration: if projected time exceeds the target, drop the farthest
  // stops (proportionally) and re-optimize, up to MAX_FIT_ITERATIONS times.
  // Cheap pre-trim (no API cost): keep the largest nearest-first prefix whose estimated
  // tour fits the target, so the first Routes call usually already fits.
  if (targetMins) {
    while (candidates.length > 2) {
      const mode = pickTravelMode(candidates, opts.travelPref);
      if (estimateTourMins(start, candidates, mode, AVG_VISIT_MINS, endPt) <= targetMins) break;
      candidates = candidates.slice(0, candidates.length - 1);
    }
  }
  let result = null;
  for (let iter = 0; iter < MAX_FIT_ITERATIONS; iter++) {
    result = await requestRoute(start, candidates, endFromOpts());
    if (!result) return;
    if (!targetMins || result.totalMins <= targetMins * 1.1 || candidates.length <= 2) break;
    const perStop = result.totalMins / candidates.length;
    let keep = Math.max(2, Math.min(candidates.length - 1, Math.floor(targetMins / perStop)));
    candidates = candidates.slice(0, keep); // already sorted nearest-first
  }

  if (opts.fewerUturns && result.travelMode !== 'WALK' && result.encoded) {
    // Experimental: if Google's order has 2+ U-turns, also try a street sweep and keep the cheaper one.
    const cost = (r) => r.totalMins + r.turns.uturns + 0.3 * r.turns.lefts;
    result.turns = countTurns(decodePolyline(result.encoded));
    if (result.turns.uturns >= 2) {
      const sweep = streetSweepOrder(start, result.ordered);
      const alt = await requestRoute(start, sweep, endFromOpts(), true);
      if (alt && alt.encoded) {
        alt.turns = countTurns(decodePolyline(alt.encoded));
        if (cost(alt) < cost(result)) {
          showToast('Street-sweep order: ' + alt.turns.uturns + ' U-turns vs ' + result.turns.uturns);
          result = alt;
        }
      }
    }
  }
  if (runTarget.by && Date.now() + result.totalMins * 60000 > runTarget.by + 5 * 60000) {
    showToast('Ends ~' + fmtTime(new Date(Date.now() + result.totalMins * 60000)) + ', after your ' + fmtTime(new Date(runTarget.by)) + ' return time');
  }
  const route = {
    stops: result.ordered.map(s => ({
      name: s.name, address: s.address, latitude: s.latitude, longtitude: s.longtitude,
      db: s.db, rowid: s.rowid, sts: s.sts, marker: s.marker, done: false
    })),
    legSecs: result.legSecs,
    totalMins: result.totalMins,
    travelMode: result.travelMode,
    start: start,
    end: opts.defaultEnd
      ? { lat: opts.defaultEnd.lat, lng: opts.defaultEnd.lng, name: opts.defaultEnd.name }
      : { lat: start.lat, lng: start.lng, name: opts.customStart ? opts.customStart.name : 'start', same: true },
    encoded: result.encoded,
    returnBy: runTarget.by,
    savedAt: Date.now()
  };
  try { localStorage.setItem(ROUTE_KEY, JSON.stringify(route)); } catch (e) {}
  renderRoute(map, route, true);
}

// Pin nudging: a pin can sit nearer a boulevard behind the house than the street named in its address,
// and Google snaps a waypoint to the nearest road (the reverse geocoder's "nearest road" can disagree, so
// it cannot predict the snap). So: route once, reverse-geocode where each stop snapped (a point on a road),
// and for stops that snapped to a different street than their address, move the waypoint toward the side
// where the address's street is (middle of the arc of ring points whose road matches) and route again.
// Results are cached per stop on this device (geocoding calls cost money); the stop keeps its pin.
const NUDGE_KEY = 'jowla-nudge-v2';
const NUDGE_RADII = [15, 25, 40];
let nudgeCache = null;
function nudgeStore() {
  if (!nudgeCache) { try { nudgeCache = JSON.parse(localStorage.getItem(NUDGE_KEY) || '{}'); } catch (e) { nudgeCache = {}; } }
  return nudgeCache;
}
function nudgeKeyOf(s) {
  return s.db != null && s.rowid != null ? s.db + ':' + s.rowid : s.latitude.toFixed(5) + ',' + s.longtitude.toFixed(5);
}
async function roadAt(geocoder, lat, lng) {
  try {
    const r = await geocoder.geocode({ location: { lat, lng } });
    const res = (r.results || []).find((x) => x.types && x.types.includes('route'));
    const c = res && res.address_components.find((a) => a.types.includes('route'));
    return c ? c.long_name : null;
  } catch (e) { return undefined; } // error (quota, network): unknown, do not cache
}
/** [lat, lng] on the address street's side of the pin, or null. */
async function computeNudge(geocoder, s, want) {
  for (const r of NUDGE_RADII) {
    const pts = ringPoints(s.latitude, s.longtitude, r, 12);
    const names = await Promise.all(pts.map((p) => roadAt(geocoder, p.lat, p.lng)));
    const i = arcCenter(names.map((n) => !!n && sameStreet(n, want)));
    if (i >= 0) return [pts[i].lat, pts[i].lng];
  }
  return null;
}
/** Check where each ordered stop snapped; cache a nudge for those on the wrong street. Returns how many changed. */
async function fixBadSnaps(geocoder, stops, snaps) {
  const store = nudgeStore();
  let changed = 0;
  await Promise.all(stops.map(async (s, i) => {
    const want = streetKey(s.address), key = nudgeKeyOf(s), hit = store[key];
    if (!want || !snaps[i] || (hit && hit.s === want)) return;
    const road = await roadAt(geocoder, snaps[i].lat, snaps[i].lng);
    if (road === undefined) return;
    if (road && !sameStreet(road, want)) {
      const p = await computeNudge(geocoder, s, want);
      store[key] = { s: want, p };
      if (p) changed++;
    } else store[key] = { s: want, p: null };
  }));
  try { localStorage.setItem(NUDGE_KEY, JSON.stringify(store)); } catch (e) {}
  return changed;
}
/** Waypoint coordinates per stop (cached nudge where there is one); the stops keep their original pins. */
function waypointPoints(stops) {
  const store = nudgeStore();
  return stops.map((c) => {
    const hit = store[nudgeKeyOf(c)];
    return hit && hit.p && hit.s === streetKey(c.address) ? { lat: hit.p[0], lng: hit.p[1] } : { lat: c.latitude, lng: c.longtitude };
  });
}

async function requestRoute(start, candidates, endPoint, fixedOrder, retried) {
  const travelMode = pickTravelMode(candidates, opts.travelPref);
  // The end is always a location (custom end, else back to the start), never a stop.
  // The end is the start (round trip) unless a stop was chosen as the final stop.
  const endPt = endPoint ? { lat: endPoint.lat, lng: endPoint.lng } : { lat: start.lat, lng: start.lng };
  const intermediates = candidates;

  // DRIVE only: start in the direction of travel (fewer U-turns). No sideOfRoad: residential streets
  // are undivided, so both sides are visited from one stop and the order should not depend on the side.
  const drive = travelMode !== 'WALK';
  const wpts = drive ? waypointPoints(intermediates) : intermediates.map((c) => ({ lat: c.latitude, lng: c.longtitude }));
  // Pin lat/lng, not the street address: tested on real stops, address waypoints entered from the wrong
  // street (a back-to-back neighbour) more often than the pin did (0.26.5).
  const buildBody = (hints) => ({
    origin: { location: Object.assign({ latLng: { latitude: start.lat, longitude: start.lng } }, hints && start.heading != null ? { heading: start.heading } : {}) },
    destination: { location: { latLng: { latitude: endPt.lat, longitude: endPt.lng } } },
    intermediates: intermediates.map((c, i) => ({ location: { latLng: { latitude: wpts[i].lat, longitude: wpts[i].lng } } })),
    travelMode: travelMode,
    optimizeWaypointOrder: !fixedOrder
  });
  const post = (hints) => fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': API_KEY,
        'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.optimizedIntermediateWaypointIndex,routes.legs.duration,routes.legs.endLocation'
      },
      body: JSON.stringify(buildBody(hints))
    });

  try {
    let res = await post(drive);
    if (!res.ok && drive && res.status === 400) res = await post(false); // hints rejected: plain request
    if (!res.ok) {
      const errText = await res.text();
      showToast('Routes API error ' + res.status + ': ' + errText.slice(0, 120), { type: 'error' });
      return null;
    }

    const data = await res.json();
    const route = data.routes && data.routes[0];
    if (!route) {
      showToast('No route returned', { type: 'error' });
      return null;
    }

    const order = route.optimizedIntermediateWaypointIndex || intermediates.map((_, i) => i);
    const ordered = order.map(i => intermediates[i]);

    // Did any stop snap to a different street than its address? Nudge those waypoints and route once more.
    if (drive && !retried && window.google && google.maps && google.maps.Geocoder) {
      const legs = route.legs || [];
      const snaps = ordered.map((_, i) => { const ll = legs[i] && legs[i].endLocation && legs[i].endLocation.latLng; return ll ? { lat: ll.latitude, lng: ll.longitude } : null; });
      const timeout = new Promise((res) => setTimeout(() => res(0), 8000));
      const changed = await Promise.race([fixBadSnaps(new google.maps.Geocoder(), ordered, snaps).catch(() => 0), timeout]);
      if (changed) return requestRoute(start, candidates, endPoint, fixedOrder, true);
    }

    const durationSecs = parseInt(route.duration || '0', 10);
    const legSecs = (route.legs || []).map(l => parseInt(l.duration || '0', 10));
    return {
      ordered,
      legSecs,
      travelMode,
      encoded: route.polyline && route.polyline.encodedPolyline,
      totalMins: Math.round(durationSecs / 60) + ordered.length * AVG_VISIT_MINS // all legs incl. the end leg
    };
  } catch (e) {
    showToast('Request failed: ' + e.message, { type: 'error' });
    return null;
  }
}

let currentRoute = null;
let freshRoute = false; // true only right after a new Optimize: open at peek
/** Mid-route Optimize: re-plan the remaining stops, start a new route, or cancel. */
function askReplan(map, override) {
  const old = document.getElementById('replan-choice');
  if (old) old.remove();
  const left = currentRoute.stops.filter((x) => !x.done).length;
  const box = document.createElement('div');
  box.id = 'replan-choice';
  box.innerHTML = `<div class="rc-card"><div class="meta">A route is in progress (${left} stop${left === 1 ? '' : 's'} left).</div>` +
    `<button type="button" class="nav-btn" data-a="replan">Re-plan remaining ${left} from here</button>` +
    `<button type="button" class="nav-btn alt" data-a="new">New route</button>` +
    `<button type="button" class="nav-btn alt" data-a="cancel">Cancel</button></div>`;
  document.body.appendChild(box);
  box.addEventListener('click', (ev) => {
    const a = ev.target.closest('button[data-a]');
    if (!a && ev.target !== box) return;
    box.remove();
    const act = a ? a.dataset.a : 'cancel';
    if (act === 'replan') replanRemaining();
    else if (act === 'new') { skipReplanPrompt = true; optimizeCurrentView(map, override); }
  });
}
/** Start-of-route prompt: where to finish ("Return to") and when to be back ("Back by"). */
function askRouteStart(map, override) {
  const old = document.getElementById('route-start');
  if (old) old.remove();
  const legacy = opts.defaultEnd && !opts.defaultEnd.placeId ? opts.defaultEnd.name : '';
  const endSel = placeSel('rs-end', opts.defaultEnd && opts.defaultEnd.placeId, 'Back to start', legacy)
    .replace('</select>', '<option value="__other">Other address…</option></select>');
  const ahead = opts.returnTime && minsUntil(opts.returnTime, Date.now()) > 0;
  const timeVal = ahead ? opts.returnTime : defaultReturnTime(Date.now());
  const box = document.createElement('div');
  box.id = 'route-start';
  box.innerHTML = `<div class="rc-card" role="dialog" aria-label="Start a route"><div class="rs-title">Start a route</div>` +
    `<label class="rs-field">Return to ${endSel}</label>` +
    `<div id="rs-other" hidden><input id="rs-addr" type="text" placeholder="Type an address or place" autocomplete="off"><div id="rs-sugg"></div></div>` +
    `<div class="rs-field rs-time"><label for="rs-time">Back by</label><input id="rs-time" type="time" value="${timeVal}"${opts.noLimit ? ' disabled' : ''}>` +
    `<label class="chk"><input type="checkbox" id="rs-nolimit"${opts.noLimit ? ' checked' : ''}> No limit</label></div>` +
    `<div id="rs-err" class="rs-err" hidden></div>` +
    `<button type="button" class="nav-btn" data-a="start">Start route</button>` +
    `<button type="button" class="nav-btn alt" data-a="cancel">Cancel</button></div>`;
  document.body.appendChild(box);
  const sel = box.querySelector('#rs-end');
  const other = box.querySelector('#rs-other');
  const addr = box.querySelector('#rs-addr');
  const timeIn = box.querySelector('#rs-time');
  const noLim = box.querySelector('#rs-nolimit');
  const err = box.querySelector('#rs-err');
  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  let picked = null;
  sel.addEventListener('change', () => { other.hidden = sel.value !== '__other'; if (!other.hidden) addr.focus(); });
  if (window.google && google.maps) {
    attachPlaceAutocomplete(addr, box.querySelector('#rs-sugg'), (pt) => { picked = pt; addr.value = pt.name; });
  }
  addr.addEventListener('input', () => { if (picked && addr.value !== picked.name) picked = null; });
  noLim.addEventListener('change', () => { timeIn.disabled = noLim.checked; });
  const close = () => box.remove();
  box.addEventListener('click', async (ev) => {
    const a = ev.target.closest('button[data-a]');
    if (!a) { if (ev.target === box) close(); return; }
    if (a.dataset.a === 'cancel') { close(); return; }
    err.hidden = true;
    let mins = null, by = null;
    if (!noLim.checked) {
      if (!timeIn.value) { fail('Pick a time to be back, or tick No limit'); return; }
      mins = minsUntil(timeIn.value, Date.now());
      if (!mins) { fail('That time has already passed'); return; }
      const [h, m] = timeIn.value.split(':').map(Number);
      const d = new Date(); d.setHours(h, m, 0, 0); by = d.getTime();
    }
    const v = sel.value;
    if (v === '__other') {
      let pt = picked;
      const q = addr.value.trim();
      if (!pt) {
        if (!q) { fail('Type an address to return to'); return; }
        try { const g = await geocodeAddress(q); pt = { lat: g.lat, lng: g.lng, name: q }; } catch (e) { fail('Address not found'); return; }
      }
      opts.defaultEnd = { lat: pt.lat, lng: pt.lng, name: pt.name };
    } else if (v !== '__legacy') {
      const p = readPlaces().find((x) => x.id === v);
      opts.defaultEnd = p ? { lat: p.lat, lng: p.lng, name: p.name, placeId: p.id } : null;
    }
    opts.noLimit = noLim.checked;
    if (timeIn.value) opts.returnTime = timeIn.value;
    saveOpts();
    refreshSettingsUi();
    runTarget = { mins, by };
    close();
    skipReplanPrompt = true;
    skipStartPrompt = true;
    optimizeCurrentView(map, override);
  });
}
/** Reroute only the undone stops from the current position; done stops stay as they are. */
function replanRemaining() {
  if (optimizing || !currentRoute) return;
  const old = currentRoute;
  const done = old.stops.filter((x) => x.done);
  const todo = old.stops.filter((x) => !x.done);
  if (!todo.length) return;
  setBusy(true);
  const go = async (pos) => {
    try {
      const cands = todo.map((x) => ({ ...x, dist: haversine(pos, { lat: x.latitude, lng: x.longtitude }) }));
      const end = old.end ? { lat: old.end.lat, lng: old.end.lng, name: old.end.name } : null;
      const r = await requestRoute(pos, cands, end);
      if (!r) return;
      const strip = (x) => ({
        name: x.name, address: x.address, latitude: x.latitude, longtitude: x.longtitude,
        db: x.db, rowid: x.rowid, sts: x.sts, marker: x.marker, done: false
      });
      const route = {
        stops: done.concat(r.ordered.map(strip)),
        legSecs: done.map(() => 0).concat(r.legSecs),
        totalMins: r.totalMins, travelMode: r.travelMode, start: pos,
        end: old.end, encoded: r.encoded, returnBy: old.returnBy || null, savedAt: Date.now()
      };
      persistRouteObj(route);
      renderRoute(mapRef, route);
      showToast('Re-planned ' + todo.length + ' remaining stops');
    } catch (e) {
      showToast('Re-plan failed: ' + e.message, { type: 'error' });
    } finally { setBusy(false); }
  };
  const fb = () => go(old.start);
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition((p) => go({ lat: p.coords.latitude, lng: p.coords.longitude }), fb,
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  } else fb();
}
/** Re-optimize the current stops so the route ends at `endPoint` {lat,lng,name} (null = back to start). */
async function rerouteWithEnd(endPoint) {
  if (optimizing || !currentRoute) return;
  if (!endPoint && opts.defaultEnd) { opts.defaultEnd = null; saveOpts(); }
  const old = currentRoute;
  if (!old.stops.length) return;
  setBusy(true);
  try {
    const cands = old.stops.map((x) => ({ ...x, dist: haversine(old.start, { lat: x.latitude, lng: x.longtitude }) }));
    const r = await requestRoute(old.start, cands, endPoint);
    if (!r) return;
    const strip = (x) => ({
      name: x.name, address: x.address, latitude: x.latitude, longtitude: x.longtitude,
      db: x.db, rowid: x.rowid, sts: x.sts, marker: x.marker, done: !!(old.stops.find((o) => sameStop(o, x)) || {}).done
    });
    const route = {
      stops: r.ordered.map(strip), legSecs: r.legSecs, totalMins: r.totalMins, travelMode: r.travelMode,
      start: old.start, encoded: r.encoded, returnBy: old.returnBy || null, savedAt: Date.now(),
      end: endPoint
        ? { lat: endPoint.lat, lng: endPoint.lng, name: endPoint.name || 'end point' }
        : { lat: old.start.lat, lng: old.start.lng, name: opts.customStart ? opts.customStart.name : 'start', same: true }
    };
    persistRouteObj(route);
    renderRoute(mapRef, route);
    showToast(endPoint ? 'Route now ends at ' + route.end.name : 'Route returns to start');
  } finally { setBusy(false); }
}
function persistRouteObj(route) { try { localStorage.setItem(ROUTE_KEY, JSON.stringify(route)); } catch (e) {} }
function persistRoute() {
  try { localStorage.setItem(ROUTE_KEY, JSON.stringify(currentRoute)); } catch (e) {}
}
function nextStopUrl(s) {
  return navButtons(s.latitude, s.longtitude).primary.url;
}
function sameStop(a, b) {
  if (a.rowid != null && b.rowid != null) return String(a.rowid) === String(b.rowid) && String(a.db) === String(b.db);
  return a.latitude === b.latitude && a.longtitude === b.longtitude;
}
function stopLabel(i) {
  const s = currentRoute.stops[i];
  return `${i + 1}. ${s.name || s.address || 'Stop'}`;
}
/** Mark a stop done (from any Visit link) and toast with Undo. */
function markStopDone(s) {
  if (!currentRoute || !s || s.done) return;
  s.done = true;
  if (window.ledgerRecord) ledgerRecord(s, true);
  persistRoute();
  updateDoneUi();
  const stops = currentRoute.stops;
  const next = stops.find((x) => !x.done);
  const msg = `Stop ${stops.indexOf(s) + 1} logged · ` + (next ? `Next: ${stopLabel(stops.indexOf(next))}` : 'All done 🎉');
  showToast(msg, { action: { label: 'Undo', onClick: () => { s.done = false; if (window.ledgerRecord) ledgerRecord(s, false); if (window.quickLogUndo) quickLogUndo(s); persistRoute(); updateDoneUi(); } } });
}
window.markRouteStopDone = function (loc) {
  if (!currentRoute || !loc) return;
  const s = currentRoute.stops.find((x) => sameStop(x, loc));
  if (s) markStopDone(s);
};
/** Refresh done-state visuals: rows, markers and the primary nav button. */
window.titleCase = titleCase;
function titleCase(n) {
  if (!n) return '';
  return n === n.toUpperCase() || n === n.toLowerCase()
    ? n.toLowerCase().replace(/(^|[\s\-'(])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : n;
}

function updateDoneUi() {
  if (!currentRoute) return;
  const stops = currentRoute.stops;
  document.querySelectorAll('#route-results .stop-row:not(.end-row)').forEach((row) => {
    const done = !!stops[+row.dataset.i].done;
    row.classList.toggle('done', done);
    const b = row.querySelector('.done-btn');
    if (b) { b.setAttribute('aria-pressed', done ? 'true' : 'false'); b.classList.toggle('on', done); }
  });
  routeMarkers.forEach((m, i) => { m.content.style.opacity = stops[i] && stops[i].done ? 0.35 : 1; });
  updateEtas();
  const next = stops.find((s) => !s.done);
  const el = document.getElementById('route-primary');
  if (!el) return;
  if (!next) {
    el.innerHTML = '<div class="meta">All stops done 🎉</div><button type="button" class="nav-btn" id="find-more">Find more stops</button>';
    const fm = document.getElementById('find-more');
    if (fm) fm.addEventListener('click', () => { skipReplanPrompt = true; optimizeCurrentView(mapRef); });
    return;
  }
  const n = stops.indexOf(next) + 1;
  const vUrl = window.visitDetailsUrl ? visitDetailsUrl(next) : '';
  const nextEta = computeEtas(stops, currentRoute.legSecs, Date.now()).etas[n - 1];
  el.innerHTML = `<div class="next-line">Next \u00b7 <b>${n}. ${escapeHtml(titleCase(next.name) || next.address || 'Stop')}</b>${nextEta ? ' \u00b7 <span class="next-eta">' + fmtTime(new Date(nextEta)) + '</span>' : ''}${next.name && addressLine1(next.address) ? `<span class="addr">${escapeHtml(addressLine1(next.address))}</span>` : ''}</div>` +
    `<a class="nav-btn go-btn${navButtons(next.latitude, next.longtitude).primary.app === 'apple' ? ' apple' : ''}" href="${escapeHtml(nextStopUrl(next))}" target="_blank" rel="noopener">Go</a>` +
    (vUrl ? `<a class="nav-btn log" id="log-visit" href="${escapeHtml(vUrl)}" target="_blank" rel="noopener">Log visit ✓</a>` : '');
  const log = document.getElementById('log-visit');
  if (log) log.addEventListener('click', () => markStopDone(next));
  if (window.renderQuickLog) renderQuickLog(el, next);
}

function renderRoute(map, route, fresh) {
  freshRoute = !!fresh;
  currentRoute = route;
  showRoutePanel(route.stops, route.totalMins, route.travelMode, route.start, route.legSecs, route.end);
  drawPolyline(map, route.encoded);
  drawNumberedMarkers(map, route.stops);
}

let restoringRoute = false;

function restoreLastRoute(map) {
  try {
    const raw = localStorage.getItem(ROUTE_KEY);
    if (!raw) return;
    const route = JSON.parse(raw);
    if (!route || Date.now() - route.savedAt > ROUTE_MAX_AGE_MS) return;
    restoringRoute = true;
    renderRoute(map, route);
  } catch (e) {}
  restoringRoute = false;
}


function drawPolyline(map, encoded) {
  if (currentPolyline) currentPolyline.setMap(null);
  if (!encoded || !google.maps.geometry) return;
  const path = google.maps.geometry.encoding.decodePath(encoded);
  currentPolyline = new google.maps.Polyline({
    path: path,
    geodesic: true,
    strokeColor: '#1a73e8',
    strokeWeight: 5,
    map: map
  });
}

const SHEET_STATES = ['peek', 'half', 'full'];

const SHEET_KEY = 'jowla-sheet-state';
function savedSheet() {
  try { const v = localStorage.getItem(SHEET_KEY); return SHEET_STATES.indexOf(v) >= 0 ? v : 'peek'; } catch (e) { return 'peek'; }
}
function setSheet(state) {
  const panel = document.getElementById('route-panel');
  if (!panel) return;
  panel.classList.remove('peek', 'half', 'full');
  panel.classList.add(state);
  panel.style.height = '';
  try { localStorage.setItem(SHEET_KEY, state); } catch (e) {}
  document.body.classList.toggle('sheet-expanded', state !== 'peek');
  syncSheetPeek();
}
/** Keep FABs exactly above the peek sheet, whatever height its content needs. */
function syncSheetPeek() {
  const panel = document.getElementById('route-panel');
  if (!panel || !panel.classList.contains('visible') || !panel.classList.contains('peek')) return;
  if (window.matchMedia('(min-width: 640px)').matches) return;
  document.documentElement.style.setProperty('--sheet-peek', panel.offsetHeight + 'px');
}
function currentSheet() {
  const panel = document.getElementById('route-panel');
  return SHEET_STATES.find((s) => panel.classList.contains(s)) || 'peek';
}

function ensurePanel() {
  let panel = document.getElementById('route-panel');
  if (panel) return panel;
  panel = document.createElement('div');
  panel.id = 'route-panel';
  panel.classList.add('peek');
  panel.innerHTML = `
    <div id="route-handle"></div>
    <div id="route-panel-header">
      <span id="route-summary">Optimized Route</span>
      <div class="header-btns">
        <button id="route-minimize-btn" title="Minimize" type="button">–</button>
        <button id="route-close-btn" title="Close" type="button">&times;</button>
      </div>
    </div>
    <div id="route-primary"></div>
    <div id="route-panel-body">
      <div id="route-results"></div>
      <details class="route-settings-box"><summary class="settings-btn"><span class="ic">⚙</span>Route settings<span class="chev">▾</span></summary><div id="route-settings"></div></details>
    </div>
  `;
  document.body.appendChild(panel);
  if (window.ResizeObserver) new ResizeObserver(syncSheetPeek).observe(panel);

  const minBtn = document.getElementById('route-minimize-btn');
  const isDesktop = () => window.matchMedia('(min-width: 640px)').matches;
  const syncMin = () => {
    const m = panel.classList.contains('minimized');
    minBtn.textContent = m ? '+' : '–';
    minBtn.title = m ? 'Expand' : 'Minimize';
  };
  minBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isDesktop()) panel.classList.toggle('minimized');
    else setSheet(currentSheet() === 'peek' ? 'half' : 'peek');
    syncMin();
  });
  document.getElementById('route-fab').addEventListener('click', () => {
    panel.classList.add('visible');
    document.body.classList.remove('no-sheet', 'route-closed');
    setSheet(savedSheet());
  });
  document.getElementById('route-close-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    panel.classList.remove('visible', 'minimized');
    document.body.classList.add('no-sheet');
    if (currentRoute) document.body.classList.add('route-closed');
    document.body.classList.remove('sheet-expanded'); // otherwise the floating buttons stay hidden
    syncMin();
  });

  // Tap header to cycle states; drag handle/header to snap to nearest state.
  const grab = [document.getElementById('route-handle'), document.getElementById('route-panel-header')];
  let startY = null, startH = 0, moved = false;
  grab.forEach((el) => {
    el.addEventListener('touchstart', (e) => {
      if (isDesktop()) return;
      startY = e.touches[0].clientY; startH = panel.offsetHeight; moved = false;
      panel.classList.add('dragging');
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (startY == null) return;
      const dy = startY - e.touches[0].clientY;
      if (Math.abs(dy) > 6) moved = true;
      if (moved) panel.style.height = Math.max(80, Math.min(window.innerHeight * 0.9, startH + dy)) + 'px';
    }, { passive: true });
    el.addEventListener('touchend', () => {
      if (startY == null) return;
      panel.classList.remove('dragging');
      if (moved) {
        const h = panel.offsetHeight, vh = window.innerHeight;
        const targets = { peek: 150, half: vh * 0.5, full: vh * 0.9 };
        const best = SHEET_STATES.reduce((a, b) => Math.abs(targets[b] - h) < Math.abs(targets[a] - h) ? b : a);
        setSheet(best);
      }
      startY = null;
      el._swallow = moved; // suppress the click that follows a drag
    });
    el.addEventListener('click', (e) => {
      if (el._swallow) { el._swallow = false; return; }
      if (isDesktop() || e.target.closest('button')) return;
      setSheet(SHEET_STATES[(SHEET_STATES.indexOf(currentSheet()) + 1) % 3]);
    });
  });

  refreshSettingsUi();
  return panel;
}

function placeSel(id, selectedId, firstLabel, legacyName) {
  return `<select id="${id}"><option value="">${firstLabel}</option>` +
    (legacyName ? `<option value="__legacy" selected>${escapeHtml(legacyName)} (saved earlier)</option>` : '') +
    readPlaces().map((p) => `<option value="${escapeHtml(p.id)}"${p.id === selectedId ? ' selected' : ''}>${escapeHtml(p.name)}</option>`).join('') +
    `</select>`;
}

function refreshSettingsUi() {
  const el = document.getElementById('route-settings');
  if (!el) return;
  const sel = (id, val, items) =>
    `<select id="${id}">` +
    items.map(([v, label]) => `<option value="${v}"${String(v) === String(val) ? ' selected' : ''}>${label}</option>`).join('') +
    `</select>`;

  el.innerHTML = `
    <div class="settings">
      <label>Skip visited within ${sel('opt-days', opts.recentDays, [[30, '30 days'], [90, '90 days'], [180, '180 days']])}</label>
      <label class="chk"><input type="checkbox" id="opt-recent"${opts.includeRecent ? ' checked' : ''}> Include recently visited</label>
      <label>Fewer U-turns (uses one more request) ${sel('opt-uturn', opts.fewerUturns ? '1' : '0', [['0', 'Off'], ['1', 'On']])}</label>
      <label>Stop choice ${sel('opt-choice', opts.stopChoice, [['nearest', 'Nearest'], ['best', 'Most visits per hour']])}</label>
      <label>Travel mode ${sel('opt-mode', opts.travelPref, [['DRIVE', 'Drive'], ['WALK', 'Walk'], ['auto', 'Auto']])}</label>
      <label>Preferred maps app ${sel('opt-nav', navPref(), [['google', 'Google Maps'], ['apple', 'Apple Maps']])}</label>
      <label>Start ${placeSel('opt-start', opts.customStart && opts.customStart.placeId, 'My location', opts.customStart && !opts.customStart.placeId ? opts.customStart.name : '')}</label>
      <label>End ${placeSel('opt-end', opts.defaultEnd && opts.defaultEnd.placeId, 'Back to start')}</label>
      <details class="places-box"><summary class="settings-btn"><span class="ic">&#9873;</span>Places<span class="chev">▾</span></summary>
        <div id="places-list">${readPlaces().map((p) => `<div class="place-row"><span>${escapeHtml(p.name)}</span><button type="button" class="place-del" data-id="${escapeHtml(p.id)}" aria-label="Delete ${escapeHtml(p.name)}">&times;</button></div>`).join('') || '<div class="meta">No saved places yet.</div>'}</div>
        <input id="place-name" type="text" placeholder="Name (Home, Masjid…)" autocomplete="off">
        <input id="place-addr" type="text" placeholder="Address (leave blank to use my location)" autocomplete="off">
        <div id="place-sugg"></div>
        <button type="button" id="place-save" class="nav-btn set-end">Save place</button>
      </details>
      <button id="opt-rerun" type="button" class="nav-btn primary">Optimize</button>
      ${window.syncSettingsHtml ? syncSettingsHtml() : ''}
      <button id="opt-refresh" type="button" class="nav-btn set-end">Refresh data</button>
      <button id="opt-tour" type="button" class="nav-btn set-end">Replay tour</button>
      <div class="version">v${APP_VERSION}</div>
    </div>`;

  document.getElementById('opt-days').addEventListener('change', (e) => { opts.recentDays = parseInt(e.target.value, 10); saveOpts(); });
  document.getElementById('opt-uturn').addEventListener('change', (e) => { opts.fewerUturns = e.target.value === '1'; saveOpts(); });
  document.getElementById('opt-choice').addEventListener('change', (e) => { opts.stopChoice = e.target.value; saveOpts(); });
  document.getElementById('opt-mode').addEventListener('change', (e) => { opts.travelPref = e.target.value; saveOpts(); });
  document.getElementById('opt-recent').addEventListener('change', (e) => { opts.includeRecent = e.target.checked; saveOpts(); });
  document.getElementById('opt-nav').addEventListener('change', (e) => {
    setNavPref(e.target.value);
    if (currentRoute) { showRoutePanel(currentRoute.stops, currentRoute.totalMins, currentRoute.travelMode, currentRoute.start, currentRoute.legSecs, currentRoute.end); }
  });
  const refBtn = document.getElementById('opt-refresh');
  if (refBtn) refBtn.addEventListener('click', () => window.refreshData && refreshData(false));
  const tourBtn = document.getElementById('opt-tour');
  if (tourBtn) tourBtn.addEventListener('click', () => window.startTour && startTour());
  const rerun = document.getElementById('opt-rerun');
  rerun.disabled = optimizing;
  rerun.addEventListener('click', () => optimizeCurrentView(mapRef));
  const placeById = (id) => readPlaces().find((p) => p.id === id);
  document.getElementById('opt-start').addEventListener('change', (e) => {
    const p = placeById(e.target.value);
    opts.customStart = p ? { lat: p.lat, lng: p.lng, name: p.name, placeId: p.id } : null;
    saveOpts();
    drawStartMarker();
    showToast(p ? 'Routes will start at ' + p.name : 'Routes start from your location');
  });
  document.getElementById('opt-end').addEventListener('change', (e) => {
    const p = placeById(e.target.value);
    opts.defaultEnd = p ? { lat: p.lat, lng: p.lng, name: p.name, placeId: p.id } : null;
    saveOpts();
    if (currentRoute && !optimizing) rerouteWithEnd(p ? { lat: p.lat, lng: p.lng, name: p.name } : null);
    else showToast(p ? 'Routes will end at ' + p.name : 'Routes return to start');
  });
  document.querySelectorAll('#places-list .place-del').forEach((b) => b.addEventListener('click', () => {
    deletePlace(b.dataset.id);
    refreshSettingsUi();
    const det = document.querySelector('.places-box');
    if (det) det.open = true;
  }));
  const addrInput = document.getElementById('place-addr');
  const addrList = document.getElementById('place-sugg');
  if (addrInput && addrList && window.google && google.maps) {
    attachPlaceAutocomplete(addrInput, addrList, (pt) => {
      addrInput.value = pt.name;
      addrInput.dataset.lat = pt.lat; addrInput.dataset.lng = pt.lng; addrInput.dataset.name = pt.name;
      const nm = document.getElementById('place-name');
      if (nm && !nm.value.trim()) nm.value = pt.name;
    });
    addrInput.addEventListener('input', () => {
      if (addrInput.value !== addrInput.dataset.name) { delete addrInput.dataset.lat; delete addrInput.dataset.lng; delete addrInput.dataset.name; }
    });
  }
  const saveBtn = document.getElementById('place-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const name = document.getElementById('place-name').value;
    const addr = document.getElementById('place-addr').value.trim();
    if (!name.trim()) { showToast('Give the place a name first', { type: 'error' }); return; }
    let pt = null;
    try {
      if (addr && addrInput && addrInput.dataset.lat) pt = { lat: parseFloat(addrInput.dataset.lat), lng: parseFloat(addrInput.dataset.lng) };
      else if (addr) pt = await geocodeAddress(addr);
      else pt = await new Promise((resolve, reject) => {
        if (!navigator.geolocation) { reject(new Error('Location unavailable')); return; }
        navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
          () => reject(new Error('Location unavailable')), { enableHighAccuracy: true, timeout: 10000 });
      });
    } catch (err) { showToast(err.message, { type: 'error' }); return; }
    if (addPlace(name, pt.lat, pt.lng)) {
      refreshSettingsUi();
      const det = document.querySelector('.places-box');
      if (det) det.open = true;
    }
  });
  if (window.bindSyncSettings) bindSyncSettings();
}

/** Places (New) autocomplete: suggestions under `input` in `listEl`; onPick({lat, lng, name}) when one is chosen. */
function attachPlaceAutocomplete(input, listEl, onPick) {
  let timer = null, placesLib = null, token = null;
  const loadPlaces = () => placesLib || (placesLib = google.maps.importLibrary('places'));
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { listEl.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      try {
        const lib = await loadPlaces();
        token = token || new lib.AutocompleteSessionToken();
        const req = { input: q, sessionToken: token };
        const b = mapRef && mapRef.getBounds();
        if (b) req.locationBias = b;
        const { suggestions } = await lib.AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
        listEl.innerHTML = '';
        suggestions.slice(0, 5).forEach((sg) => {
          const pp = sg.placePrediction;
          const btn = document.createElement('button');
          btn.type = 'button'; btn.className = 'pick-end';
          btn.textContent = pp.text.toString();
          btn.addEventListener('click', async () => {
            const place = pp.toPlace();
            await place.fetchFields({ fields: ['location', 'displayName', 'formattedAddress'] });
            token = null;
            listEl.innerHTML = '';
            onPick({ lat: place.location.lat(), lng: place.location.lng(), name: place.displayName || place.formattedAddress });
          });
          listEl.appendChild(btn);
        });
      } catch (e) {
        listEl.innerHTML = '';
        showToast('Suggestions unavailable: type the full address instead', { type: 'error' });
      }
    }, 300);
  });
}

/** Address entry for a different end point: Places (New) autocomplete suggestions, Geocoder fallback, or current location. */
function openEndPicker() {
  const pk = document.getElementById('end-picker');
  if (!pk) return;
  pk.innerHTML = '<div class="meta">Finish the route at:</div>' +
    '<input id="end-addr" type="text" placeholder="Type an address or place" autocomplete="off">' +
    '<div id="end-sugg"></div>' +
    '<div class="end-btns"><button type="button" id="end-go" class="nav-btn">Set end</button>' +
    '<button type="button" id="end-here" class="nav-btn set-end">Use my location</button></div>';
  pk.hidden = false;
  const input = document.getElementById('end-addr');
  const list = document.getElementById('end-sugg');
  const geocode = (q) => new google.maps.Geocoder().geocode({ address: q }, (res, status) => {
    if (status !== 'OK' || !res[0]) { showToast('Address not found', { type: 'error' }); return; }
    const l = res[0].geometry.location;
    rerouteWithEnd({ lat: l.lat(), lng: l.lng(), name: q });
  });
  attachPlaceAutocomplete(input, list, (pt) => rerouteWithEnd(pt));
  document.getElementById('end-go').addEventListener('click', () => {
    const q = input.value.trim();
    if (!q) { showToast('Type an address first', { type: 'error' }); return; }
    geocode(q);
  });
  document.getElementById('end-here').addEventListener('click', () => {
    if (!navigator.geolocation) { showToast('Location unavailable', { type: 'error' }); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => rerouteWithEnd({ lat: pos.coords.latitude, lng: pos.coords.longitude, name: 'My location' }),
      () => showToast('Location unavailable', { type: 'error' }),
      { enableHighAccuracy: true, timeout: 10000 });
  });
  input.focus();
  setTimeout(() => input.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
}

/** True when the route's end ETA is more than a few minutes past its "Back by" time. */
function isLate(route, endEta) {
  return !!(route && route.returnBy && endEta && endEta > route.returnBy + 2 * 60000);
}
function fmtTime(d) {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function summaryLine(count, totalMins, travelMode, end, endEta) {
  const icon = travelMode === 'WALK' ? '\u{1F6B6}' : '\u{1F697}';
  const short = end && end.name ? (end.name.length > 12 ? end.name.slice(0, 11).trim() + '\u2026' : end.name) : '';
  const named = end && !end.same && short ? short + ' ' : '';
  const endTxt = endEta ? ` \u00b7 ends ${named}${fmtTime(new Date(endEta))}` : '';
  return `${count} stops \u00b7 ${totalMins} min \u00b7 ${icon}${endTxt}`;
}
function routeSummaryText(route) {
  const left = route.stops.filter((x) => !x.done).length;
  const { endEta } = computeEtas(route.stops, route.legSecs, Date.now());
  const end = route.end || (route.start ? { same: true } : null);
  const count = left < route.stops.length ? `${left}/${route.stops.length}` : `${route.stops.length}`;
  return summaryLine(count, route.totalMins, route.travelMode, end, end ? endEta : null);
}
function updateEtas() {
  if (!currentRoute) return;
  const { etas, endEta } = computeEtas(currentRoute.stops, currentRoute.legSecs, Date.now());
  document.querySelectorAll('#route-results .stop-row').forEach((row) => {
    const el = row.querySelector('.eta');
    if (!el) return;
    if (row.classList.contains('end-row')) {
      if (endEta) el.textContent = fmtTime(new Date(endEta));
      el.classList.toggle('late', isLate(currentRoute, endEta));
      return;
    }
    const v = etas[+row.dataset.i];
    el.textContent = v ? fmtTime(new Date(v)) : '\u2713';
  });
  const sum = document.getElementById('route-summary');
  if (sum) sum.textContent = routeSummaryText(currentRoute);
  const ne = document.querySelector('#route-primary .next-eta');
  const ni = currentRoute.stops.findIndex((s) => !s.done);
  if (ne && ni >= 0 && etas[ni]) ne.textContent = fmtTime(new Date(etas[ni]));
}
setInterval(updateEtas, 60000);

function showRoutePanel(orderedStops, totalMins, travelMode, start, legSecs, end) {
  const panel = ensurePanel();
  const scroller = document.getElementById('route-panel-body');
  const keepScroll = scroller ? scroller.scrollTop : 0;
  const modeText = travelMode === 'WALK' ? 'walking' : 'driving';
  const body = document.getElementById('route-results');
  const e = escapeHtml;

  if (!end && start) end = { lat: start.lat, lng: start.lng, name: 'start', same: true };
  const endStop = end ? { latitude: end.lat, longtitude: end.lng, name: end.name } : null;
  let endEta = null;
  if (endStop && legSecs && legSecs.length > orderedStops.length) {
    endEta = Date.now() + (legSecs.reduce((a, b) => a + b, 0) + orderedStops.length * AVG_VISIT_MINS * 60) * 1000;
  }
  const sumEl = document.getElementById('route-summary');
  sumEl.textContent = summaryLine(orderedStops.length, totalMins, travelMode, end, endEta);
  sumEl.title = `${orderedStops.length} stops, about ${totalMins} min, ${modeText}`;
  // Navigation links run to the end point as the final destination.
  const navStops = endStop ? orderedStops.concat([endStop]) : orderedStops;

  const googleSegs = buildGoogleMapsSegments(navStops, start, modeText);
  const appleSegs = buildAppleMapsSegments(navStops, start, modeText);
  const appName = (app) => (app === 'apple' ? 'Apple Maps' : 'Google Maps');
  const segsFor = (app) => (app === 'apple' ? appleSegs : googleSegs);
  const pref = navPref();
  const otherApp = pref === 'apple' ? 'google' : 'apple';
  const segRow = (app) => {
    const segs = segsFor(app);
    return `<div class="seg-row"><span class="seg-app">${appName(app)}</span>` +
      segs.map((seg, i) => `<a class="seg-btn${app === 'apple' ? ' apple' : ''}" href="${e(seg.url)}" target="_blank" rel="noopener" ` +
        `aria-label="${appName(app)} ${segs.length > 1 ? e(seg.label) : 'route'}" title="${e(seg.label)}">${segs.length > 1 ? i + 1 : 'Start'}</a>`).join('') + '</div>';
  };
  const prim = segsFor(pref);
  document.getElementById('route-primary').innerHTML = prim.length
    ? `<a class="nav-btn${pref === 'apple' ? ' apple' : ''}" href="${e(prim[0].url)}" target="_blank" rel="noopener">Start in ${appName(pref)}${prim.length > 1 ? ' (' + e(prim[0].label) + ')' : ''}</a>`
    : '';

  const startsAt = (start && start.src) || (opts.customStart ? 'custom start' : 'GPS');
  let html = `<div class="meta">From filtered map view &middot; starts at ${startsAt}</div><ol>`;
  let t = Date.now();
  orderedStops.forEach((s, i) => {
    t += ((legSecs && legSecs[i]) || 0) * 1000; // travel to this stop
    const eta = legSecs && legSecs.length ? `<span class="eta">${fmtTime(new Date(t))}</span>` : '';
    const nb = navButtons(s.latitude, s.longtitude);
    const detailsUrl = visitDetailsUrl(s);
    const line1 = s.name ? addressLine1(s.address) : '';
    html += `<li class="stop-row" data-i="${i}"><button type="button" class="done-btn" aria-label="Mark done" aria-pressed="false"><span class="chk"></span></button><span class="num">${i + 1}</span>` +
      `<span class="nm">${eta}${e(titleCase(s.name) || s.address || 'Stop')}${line1 ? `<span class="addr">${e(line1)}</span>` : ''}</span>` +
      (detailsUrl ? `<a class="go visit" href="${e(detailsUrl)}" target="_blank" rel="noopener">Log</a>` : '') +
      `<a class="go" href="${e(nb.primary.url)}" target="_blank" rel="noopener">Go</a></li>`;
    t += AVG_VISIT_MINS * 60 * 1000; // time spent at this stop
  });
  if (endStop) {
    t += ((legSecs && legSecs[orderedStops.length]) || 0) * 1000;
    const late = isLate(currentRoute, t);
    const eEta = legSecs && legSecs.length > orderedStops.length
      ? `<span class="eta${late ? ' late' : ''}"${late ? ` title="After your ${fmtTime(new Date(currentRoute.returnBy))} return time"` : ''}>${fmtTime(new Date(t))}</span>` : '';
    const nbE = navButtons(endStop.latitude, endStop.longtitude);
    html += `<li class="stop-row end-row" data-end="1"><span class="num end">E</span><span class="nm">${eEta}${e(end.same ? 'End: back at ' + end.name : 'End: ' + end.name)}</span>` +
      `<a class="go" href="${e(nbE.primary.url)}" target="_blank" rel="noopener">Go</a></li>`;
  }
  html += `</ol>`;
  if (end && !end.same) html += `<button type="button" class="nav-btn reset-end">Reset: return to start</button>`;
  else html += `<button type="button" class="nav-btn set-end">Set a different end point…</button>`;
  html += `<button type="button" class="nav-btn secondary" id="toggle-pins"></button>`;
  html += `<button type="button" class="nav-btn secondary" id="clear-route">Clear route</button>`;
  html += `<div id="end-picker" hidden></div>`;

  html += `<div class="seg-grid">${segRow(pref)}${segRow(otherApp)}</div>`;

  body.innerHTML = html;
  body.querySelectorAll('.stop-row:not(.end-row)').forEach((row) => {
    row.addEventListener('click', (ev) => {
      const s = orderedStops[+row.dataset.i];
      if (ev.target.closest('a.visit')) { markStopDone(s); return; }
      if (ev.target.closest('a')) return;
      if (ev.target.closest('.done-btn')) {
        s.done = !s.done;
        if (window.ledgerRecord) ledgerRecord(s, s.done);
        persistRoute();
        updateDoneUi();
        return;
      }
      if (mapRef && s) { mapRef.panTo({ lat: s.latitude, lng: s.longtitude }); mapRef.setZoom(18); }
    });
  });

  const tp = body.querySelector('#toggle-pins');
  if (tp) { setPinsToggleLabel(); tp.addEventListener('click', () => { hideOtherPins = !hideOtherPins; setPinsToggleLabel(); applyPinVisibility(); }); }
  const clr = body.querySelector('#clear-route');
  if (clr) clr.addEventListener('click', () => { window.clearRoute(); showToast('Route cleared'); });
  const setEnd = body.querySelector('.set-end');
  if (setEnd) setEnd.addEventListener('click', openEndPicker);
  const rst = body.querySelector('.reset-end');
  if (rst) rst.addEventListener('click', () => rerouteWithEnd(null));

  panel.classList.remove('minimized');
  if (restoringRoute) {
    // Reopened app: keep the list closed; the route FAB opens it on demand.
    restoringRoute = false;
    panel.classList.remove('visible');
    document.body.classList.add('no-sheet', 'route-closed');
    document.body.classList.remove('sheet-expanded');
  } else {
    panel.classList.add('visible');
    document.body.classList.remove('no-sheet', 'route-closed');
    setSheet(freshRoute ? 'peek' : savedSheet());
  }
  freshRoute = false;
  if (scroller) scroller.scrollTop = keepScroll;
  document.getElementById('route-minimize-btn').textContent = '–';
  updateDoneUi();
}

window.clearRoute = function () {
  clearRouteOverlays();
  currentRoute = null;
  applyPinVisibility();
  try { localStorage.removeItem(ROUTE_KEY); } catch (e) {}
  const panel = document.getElementById('route-panel');
  if (panel) panel.classList.remove('visible', 'minimized');
  document.body.classList.add('no-sheet');
  document.body.classList.remove('sheet-expanded', 'route-closed');
};
window.addOptimizeControl = addOptimizeControl;

/* Offline boot: if the Maps JS API never loads (offline / blocked), still show the saved
   route list, Go links, Log and done toggles. Overlays are drawn when Maps does load. */
window.addEventListener('load', function () {
  setTimeout(function () {
    if (window.google && window.google.maps) return;
    try {
      const raw = localStorage.getItem(ROUTE_KEY);
      if (!raw) return;
      const route = JSON.parse(raw);
      if (!route || !route.stops || Date.now() - route.savedAt > ROUTE_MAX_AGE_MS) return;
      currentRoute = route;
      restoringRoute = true;
      showRoutePanel(route.stops, route.totalMins, route.travelMode, route.start, route.legSecs, route.end);
      restoringRoute = false;
      updateDoneUi();
      showToast('Map unavailable offline; route list still works', { type: 'error' });
    } catch (e) {}
  }, 3000);
});
