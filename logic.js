/** Pure logic shared by the app and tests/*.test.js (no DOM, no Google Maps). UMD like segments.js. */
(function (root) {
  var CLUSTER_RADIUS_KM = 0.4;
  var CLUSTER_MIN_STOPS = 4;
  var CLUSTER_MAX_POINTS = 2000;
  var CLUSTER_TOP_N = 5;

  function parseCityParam(raw) {
    if (!raw || raw === 'null') return null;
    try {
      var decoded = decodeURIComponent(raw);
      // Handles City===%27Princeton%27 or City=='Princeton' or City=Princeton
      decoded = decoded.replace(/^=+/, '').replace(/^'+|'+$/g, '').trim();
      return decoded || null;
    } catch (e) {
      return raw;
    }
  }

  function matchesFilters(loc, f, now) {
    now = now || Date.now();
    if (f.city && loc.city !== f.city) return false;
    if (f.status) {
      var s = loc._sts;
      if (f.status === 'S' && s.indexOf('student') === -1) return false;
      if (f.status === 'K' && s.indexOf('khususi') === -1) return false;
      if (f.status === 'F' && s.indexOf('follow') === -1) return false;
      if (f.status === 'W' && s.indexOf('week') === -1) return false;
    }
    if (f.name && loc._name.indexOf(f.name.toLowerCase()) === -1) return false;
    if (f.visited) {
      // Never-visited (or unparseable date) counts as "not visited in the last N days".
      if (loc._visitMs != null) {
        var days = (now - loc._visitMs) / (1000 * 60 * 60 * 24);
        if (f.visited === '0') return false;
        if (f.visited === '1' && days < 30) return false;
        if (f.visited === '3' && days < 90) return false;
        if (f.visited === '6' && days < 180) return false;
      }
    }
    return true;
  }

  /** Automation rows ("[auto] comment update" + "[auto]: maybe rental" tag with no human text) are not real visits. */
  function isAutoVisit(loc) {
    var vc = (loc.visitcode || '').toString().toLowerCase();
    if (vc.indexOf('[auto]') === -1) return false;
    var c = (loc.comments || '').toString().replace(/\[auto\]\s*:?\s*maybe rental\.?/gi, '').replace(/\[auto\][:\s]*/gi, '').trim();
    return c === '';
  }

  function filtersToQuery(f) {
    var params = [];
    if (f.city) params.push('City===' + encodeURIComponent("'" + f.city + "'"));
    if (f.status) params.push('S=' + f.status);
    params.push('F=' + encodeURIComponent(f.name || 'Search'));
    if (f.visited) params.push('P=' + f.visited);
    return '?' + params.join('&');
  }

  /** ETAs from now, starting at the first undone stop; done stops get null. */
  function computeEtas(stops, legSecs, now, visitMins) {
    visitMins = visitMins == null ? 3 : visitMins;
    const etas = []; let t = now; let endEta = null;
    const hasLegs = legSecs && legSecs.length;
    stops.forEach((s, i) => {
      if (s.done) { etas.push(null); return; }
      t += ((legSecs && legSecs[i]) || 0) * 1000;
      etas.push(hasLegs ? t : null);
      t += visitMins * 60 * 1000;
    });
    if (legSecs && legSecs.length > stops.length) endEta = t + (legSecs[stops.length] || 0) * 1000;
    return { etas, endEta };
  }

  /** Rough tour time: nearest-neighbour path from start to `end` (default: back to start) (haversine x 1.3 detour) + visits. */
  function estimateTourMins(start, cands, mode, visitMins, end) {
    visitMins = visitMins == null ? 3 : visitMins;
    const kmh = mode === 'WALK' ? 4.5 : 30;
    let km = 0, cur = { lat: start.lat, lng: start.lng };
    const left = cands.map((c) => ({ lat: c.latitude, lng: c.longtitude }));
    while (left.length) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < left.length; i++) {
        const d = haversine(cur, left[i]);
        if (d < bd) { bd = d; bi = i; }
      }
      km += bd; cur = left.splice(bi, 1)[0];
    }
    var fin = end || start;
    km += haversine(cur, { lat: fin.lat, lng: fin.lng });
    return (km * 1.3 / kmh) * 60 + cands.length * visitMins;
  }

  function haversine(a, b) {
    const R = 6371;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const x =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((a.lat * Math.PI) / 180) *
        Math.cos((b.lat * Math.PI) / 180) *
        Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  /** stops: [{latitude, longtitude, ...}] -> [{stops, centroid, count, spreadKm}] best first */
  function findClusters(stops, radiusKm, minStops) {
    radiusKm = radiusKm || CLUSTER_RADIUS_KM;
    minStops = minStops || CLUSTER_MIN_STOPS;
    const pts = stops.slice(0, CLUSTER_MAX_POINTS);
    if (pts.length < minStops) return [];

    // Grid buckets (cell ~ radius) so neighbor lookups stay cheap.
    const cellLat = radiusKm / 111;
    const cellLng = radiusKm / (111 * Math.cos((pts[0].latitude * Math.PI) / 180));
    const key = (la, ln) => Math.floor(la / cellLat) + ',' + Math.floor(ln / cellLng);
    const grid = new Map();
    pts.forEach((p, i) => {
      const k = key(p.latitude, p.longtitude);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    });
    const near = (p) => {
      const out = [];
      const cx = Math.floor(p.latitude / cellLat), cy = Math.floor(p.longtitude / cellLng);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          (grid.get((cx + dx) + ',' + (cy + dy)) || []).forEach((j) => {
            const q = pts[j];
            if (haversine({ lat: p.latitude, lng: p.longtitude }, { lat: q.latitude, lng: q.longtitude }) <= radiusKm) out.push(j);
          });
        }
      }
      return out;
    };

    const neighbors = pts.map(near);
    const order = pts.map((_, i) => i).sort((a, b) => neighbors[b].length - neighbors[a].length);
    const taken = new Array(pts.length).fill(false);
    const clusters = [];

    order.forEach((seed) => {
      if (taken[seed]) return;
      const members = neighbors[seed].filter((j) => !taken[j]);
      if (members.length < minStops) return;
      members.forEach((j) => { taken[j] = true; });
      const group = members.map((j) => pts[j]);
      const centroid = {
        lat: group.reduce((s, p) => s + p.latitude, 0) / group.length,
        lng: group.reduce((s, p) => s + p.longtitude, 0) / group.length
      };
      const spreadKm = 2 * Math.max(...group.map((p) => haversine(centroid, { lat: p.latitude, lng: p.longtitude })));
      clusters.push({ stops: group, centroid, count: group.length, spreadKm, score: group.length - spreadKm });
    });

    return clusters.sort((a, b) => b.score - a.score).slice(0, CLUSTER_TOP_N);
  }

  /** Travel mode from stop spacing: WALK when the median nearest-neighbour gap is < 250 m and the
      set spans < 1.5 km; `pref` 'WALK' / 'DRIVE' overrides, anything else means auto. */
  function pickTravelMode(cands, pref) {
    if (pref === 'WALK' || pref === 'DRIVE') return pref;
    if (!cands || cands.length < 2) return 'DRIVE';
    var pts = cands.map(function (c) { return { lat: c.latitude, lng: c.longtitude }; });
    var gaps = pts.map(function (p, i) {
      var best = Infinity;
      pts.forEach(function (q, j) { if (i !== j) best = Math.min(best, haversine(p, q)); });
      return best;
    }).sort(function (a, b) { return a - b; });
    var median = gaps[Math.floor(gaps.length / 2)];
    var diameter = 0;
    pts.forEach(function (p, i) { for (var j = i + 1; j < pts.length; j++) diameter = Math.max(diameter, haversine(p, pts[j])); });
    return median < 0.25 && diameter < 1.5 ? 'WALK' : 'DRIVE';
  }

  /** Pick the stop set with the most visits per estimated minute (start -> set -> start).
   *  cands: eligible stops (any order). Seeds are the start and the best clusters; for each seed the nearest
   *  maxStops stops are trimmed to fit targetMins. Returns { stops, label, mins, perHour }. */
  function bestStopSet(start, cands, mode, targetMins, maxStops, visitMins, end) {
    if (!cands.length) return null;
    var seeds = [{ lat: start.lat, lng: start.lng, label: 'Nearest' }];
    findClusters(cands, 0.4, 4).slice(0, 5).forEach(function (c) {
      seeds.push({ lat: c.centroid.lat, lng: c.centroid.lng, label: 'Best block: ' + c.count + ' stops' });
    });
    var best = null;
    seeds.forEach(function (seed) {
      var set = cands.map(function (c) { return { c: c, d: haversine(seed, { lat: c.latitude, lng: c.longtitude }) }; })
        .sort(function (a, b) { return a.d - b.d; }).slice(0, maxStops).map(function (x) { return x.c; });
      var mins = estimateTourMins(start, set, mode, visitMins, end);
      while (set.length > 2 && targetMins && mins > targetMins) { set.pop(); mins = estimateTourMins(start, set, mode, visitMins, end); }
      var perHour = set.length / mins * 60;
      // Require a clear (5%) win over the first (nearest) set so ties stay with Nearest.
      if (!best || perHour > best.perHour * 1.05) best = { stops: set, label: seed.label, mins: Math.round(mins), perHour: perHour };
    });
    return best;
  }

  /** Decode a Google encoded polyline (precision 5) -> [{lat,lng}]. */
  function decodePolyline(str) {
    var pts = [], i = 0, lat = 0, lng = 0;
    while (i < str.length) {
      for (var k = 0; k < 2; k++) {
        var shift = 0, result = 0, b;
        do { b = str.charCodeAt(i++) - 63; result |= (b & 31) << shift; shift += 5; } while (b >= 32);
        var d = (result & 1) ? ~(result >> 1) : (result >> 1);
        if (k === 0) lat += d; else lng += d;
      }
      pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
    }
    return pts;
  }

  function bearing(a, b) {
    var r = Math.PI / 180, dl = (b.lng - a.lng) * r;
    var y = Math.sin(dl) * Math.cos(b.lat * r);
    var x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos(dl);
    return (Math.atan2(y, x) / r + 360) % 360;
  }

  /** Count U-turns (reversal > 150 deg) and left turns (-60..-120 deg, right-hand traffic) on a path.
   *  Segments shorter than ~8 m are merged into the next vertex so GPS jitter is ignored. */
  function countTurns(pts) {
    var res = { uturns: 0, lefts: 0 };
    if (!pts || pts.length < 3) return res;
    var kept = [pts[0]];
    for (var i = 1; i < pts.length; i++) {
      if (haversine(kept[kept.length - 1], pts[i]) * 1000 >= 8 || i === pts.length - 1) kept.push(pts[i]);
    }
    for (var j = 1; j < kept.length - 1; j++) {
      var d = bearing(kept[j], kept[j + 1]) - bearing(kept[j - 1], kept[j]);
      d = ((d + 540) % 360) - 180; // -180..180, negative = left
      if (Math.abs(d) > 150) res.uturns++;
      else if (d <= -60 && d >= -120) res.lefts++;
    }
    return res;
  }

  /** "123 Main St, Town" -> "main st" (street key for grouping), '' when unparseable. */
  function streetKey(address) {
    var first = String(address || '').split(',')[0].toLowerCase().replace(/^\s*\d+[a-z]?\s+/, '').replace(/\s+(apt|unit|ste|suite|#).*$/, '').trim();
    return first;
  }

  /** "123 Main St, Town" -> "123 Main St" (first address line, trimmed). */
  function addressLine1(address) {
    return String(address || '').split(',')[0].trim();
  }

  var SUFFIX = { street: 'st', drive: 'dr', road: 'rd', lane: 'ln', avenue: 'ave', boulevard: 'blvd', court: 'ct', circle: 'cir', place: 'pl', trail: 'trl', parkway: 'pkwy', terrace: 'ter', highway: 'hwy', north: 'n', south: 's', east: 'e', west: 'w' };
  /** "Platinum Drive" / "platinum dr." -> "platinum dr" (suffix and direction words abbreviated). */
  function normStreet(name) {
    return String(name || '').toLowerCase().replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean).map(function (w) { return SUFFIX[w] || w; }).join(' ');
  }
  /** True when two street names are the same road ("Platinum Drive" vs "platinum dr"). */
  function sameStreet(a, b) {
    var x = normStreet(a), y = normStreet(b);
    return !!x && x === y;
  }
  /** n points on a circle of radius metres around a lat/lng (for nudging a pin toward another road). */
  function ringPoints(lat, lng, radiusM, n) {
    var out = [], dLat = radiusM / 111320, dLng = radiusM / (111320 * Math.cos(lat * Math.PI / 180));
    for (var i = 0; i < n; i++) {
      var a = 2 * Math.PI * i / n;
      out.push({ lat: lat + dLat * Math.cos(a), lng: lng + dLng * Math.sin(a) });
    }
    return out;
  }

  /** Index at the middle of the longest circular run of true values, or -1 when none. */
  function arcCenter(flags) {
    var n = flags.length, bestLen = 0, bestStart = -1, i = 0;
    while (i < 2 * n) {
      if (!flags[i % n]) { i++; continue; }
      var j = i;
      while (j < i + n && flags[j % n]) j++;
      if (j - i > bestLen) { bestLen = j - i; bestStart = i; }
      i = j + 1;
    }
    return bestLen ? (bestStart + Math.floor((bestLen - 1) / 2)) % n : -1;
  }

  /** "Street sweep": visit each street once in one direction, chain streets by nearest end. */
  function streetSweepOrder(start, stops) {
    var groups = {};
    stops.forEach(function (s, i) { var k = streetKey(s.address) || ('~' + i); (groups[k] = groups[k] || []).push(s); });
    var list = Object.keys(groups).map(function (k) {
      var g = groups[k];
      var latSpan = Math.max.apply(null, g.map(function (s) { return s.latitude; })) - Math.min.apply(null, g.map(function (s) { return s.latitude; }));
      var lngSpan = Math.max.apply(null, g.map(function (s) { return s.longtitude; })) - Math.min.apply(null, g.map(function (s) { return s.longtitude; }));
      var key = latSpan >= lngSpan ? 'latitude' : 'longtitude';
      return g.slice().sort(function (a, b) { return a[key] - b[key]; });
    });
    var out = [], cur = { lat: start.lat, lng: start.lng };
    var pt = function (s) { return { lat: s.latitude, lng: s.longtitude }; };
    while (list.length) {
      var best = 0, bestRev = false, bd = Infinity;
      list.forEach(function (g, i) {
        var d1 = haversine(cur, pt(g[0])), d2 = haversine(cur, pt(g[g.length - 1]));
        if (d1 < bd) { bd = d1; best = i; bestRev = false; }
        if (d2 < bd) { bd = d2; best = i; bestRev = true; }
      });
      var g = list.splice(best, 1)[0];
      if (bestRev) g.reverse();
      out = out.concat(g);
      cur = pt(g[g.length - 1]);
    }
    return out;
  }

  /** Rebuild full-width sheet rows from batchGet valueRanges fetched for only the used columns.
      starts[i] = zero-based sheet column where range i begins; unfetched columns stay undefined. */
  function mergeColumnRanges(valueRanges, starts) {
    var rows = [];
    (valueRanges || []).forEach(function (vr, i) {
      (vr.values || []).forEach(function (cells, r) {
        var row = rows[r] || (rows[r] = []);
        for (var c = 0; c < cells.length; c++) row[starts[i] + c] = cells[c];
      });
    });
    for (var k = 0; k < rows.length; k++) if (!rows[k]) rows[k] = [];
    return rows;
  }

  /** URL of the status "paddle" pin for a row's marker code (e.g. "grn-blank"); '' when the row has none. */
  /** Minutes from nowMs until today's "HH:MM"; null when blank (no limit); 0 when that time has passed. */
  function minsUntil(hhmm, nowMs) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    var d = new Date(nowMs);
    d.setHours(+m[1], +m[2], 0, 0);
    return Math.max(0, Math.floor((d.getTime() - nowMs) / 60000));
  }

  /** Default return time: now + 60 min, rounded up to the next quarter hour, as "HH:MM". */
  function defaultReturnTime(nowMs) {
    var q = 15 * 60000;
    var d = new Date(Math.ceil((nowMs + 60 * 60000) / q) * q);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function pinIconUrl(code) {
    var c = String(code == null ? '' : code).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(c)) return '';
    return 'https://maps.google.com/mapfiles/kml/paddle/' + c + '.png';
  }

  var api = {
    pinIconUrl: pinIconUrl, normStreet: normStreet, sameStreet: sameStreet, ringPoints: ringPoints, arcCenter: arcCenter,
    mergeColumnRanges: mergeColumnRanges,
    decodePolyline: decodePolyline, countTurns: countTurns, streetKey: streetKey, addressLine1: addressLine1, streetSweepOrder: streetSweepOrder,
    bestStopSet: bestStopSet, minsUntil: minsUntil, defaultReturnTime: defaultReturnTime,
    isAutoVisit: isAutoVisit, parseCityParam: parseCityParam, matchesFilters: matchesFilters, filtersToQuery: filtersToQuery,
    computeEtas: computeEtas, estimateTourMins: estimateTourMins, haversine: haversine, findClusters: findClusters, pickTravelMode: pickTravelMode
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { Object.keys(api).forEach(function (k) { root[k] = api[k]; }); }
})(typeof window !== 'undefined' ? window : this);
