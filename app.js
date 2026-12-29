'use strict';
/* Flamingó navi – minimap stílusú, valódi navigáció.
   Csempék: OpenFreeMap · Keresés: Photon, tartalék: Nominatim · Útvonal: Valhalla, tartalék: OSRM */

const URLS = {
  tiles: 'https://tiles.openfreemap.org/planet',
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  search: 'https://photon.komoot.io/api/',
  nominatim: 'https://nominatim.openstreetmap.org/search',
  valhalla: 'https://valhalla1.openstreetmap.de/route',
  osrm: 'https://router.project-osrm.org/route/v1/driving/',
};
const START = [19.0402, 47.4979]; // Budapest, amíg nincs GPS

/* ---------- színvilágok: a valódi napálláshoz igazodnak ---------- */
const LOOKS = {
  day: {
    land: '#f1cdbb', green: '#c3cba0', park: '#b2c495', sand: '#f8dfb4', water: '#4fb3b8', path: '#f8dccd', rail: '#cf9f97',
    edge: '#dba898', small: '#fbe6da', mid: '#fff0e6', big: '#fffaf4', house: '#d98f86', route: '#e8364f', text: '#4a1f2c', halo: '#fff3ea', light: 0.32,
  },
  dusk: {
    land: '#8a4a68', green: '#6f5a62', park: '#64595f', sand: '#b06a62', water: '#2f5f86', path: '#a4627a', rail: '#63324f',
    edge: '#6b3555', small: '#b8708a', mid: '#cf8790', big: '#eaa595', house: '#c2606a', route: '#fff0b8', text: '#fff3ea', halo: '#5a2a48', light: 0.42,
  },
  night: {
    land: '#2f2745', green: '#2b3a47', park: '#284146', sand: '#4d3f55', water: '#125a68', path: '#4a3f63', rail: '#221b34',
    edge: '#231c37', small: '#51466c', mid: '#665783', big: '#85709b', house: '#5a4a86', route: '#ff7a8c', text: '#fbf4f7', halo: '#231c37', light: 0.3,
  },
};
const $ = id => document.getElementById(id);

/* ---------- mentett beállítások ---------- */
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('flamingo.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('flamingo.' + k, JSON.stringify(v)); } catch { /* privát mód */ } },
};
let miles = store.get('miles', false);
let voiceOn = store.get('voice', true);
let mode = store.get('mode', 'auto');
let recents = store.get('recents', []);
let lookPick = store.get('look', 'auto'); // auto | day | dusk | night
let look = 'night';
let houses3d = store.get('houses3d', true);

/* ---------- geometria ---------- */
const RAD = Math.PI / 180, EARTH = 6371008;
const norm = a => ((a % 360) + 360) % 360;
const turnBy = (from, to) => ((to - from + 540) % 360) - 180; // legrövidebb elfordulás
const flat = (o, p) => [(p[0] - o[0]) * RAD * EARTH * Math.cos(o[1] * RAD), (p[1] - o[1]) * RAD * EARTH];
const dist = (a, b) => {
  const h = Math.sin((b[1] - a[1]) * RAD / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin((b[0] - a[0]) * RAD / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
};
const bearing = (a, b) => { const [x, y] = flat(a, b); return norm(Math.atan2(x, y) / RAD); };
const move = (p, brg, m) => [
  p[0] + Math.sin(brg * RAD) * m / (EARTH * RAD * Math.cos(p[1] * RAD)),
  p[1] + Math.cos(brg * RAD) * m / (EARTH * RAD),
];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Hol tart a pont az útvonalon? {off: eltérés m, s: megtett m} */
function matchRoute(r, p, from = 0, to = Infinity) {
  let best = { off: Infinity, s: 0 };
  for (let i = 0; i < r.pts.length - 1; i++) {
    if (r.cum[i + 1] < from) continue;
    if (r.cum[i] > to) break;
    const a = flat(p, r.pts[i]), b = flat(p, r.pts[i + 1]);
    const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len2)) : 0;
    const off = Math.hypot(a[0] + dx * t, a[1] + dy * t);
    if (off < best.off) best = { off, s: r.cum[i] + (r.cum[i + 1] - r.cum[i]) * t };
  }
  return best;
}
function segAt(r, s) {
  let lo = 0, hi = r.pts.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (r.cum[m] <= s) lo = m; else hi = m - 1; }
  return lo;
}
function pointAt(r, s) {
  s = Math.max(0, Math.min(r.length, s));
  const i = segAt(r, s), d = r.cum[i + 1] - r.cum[i];
  return mix(r.pts[i], r.pts[i + 1], d ? (s - r.cum[i]) / d : 0);
}
function sliceRoute(r, a, b) {
  const out = [pointAt(r, a)];
  for (let i = segAt(r, a) + 1; i < r.pts.length && r.cum[i] < b; i++) if (r.cum[i] > a) out.push(r.pts[i]);
  out.push(pointAt(r, b));
  return out;
}
const headingAt = (r, s) => bearing(pointAt(r, Math.min(s, r.length - 6) - 3), pointAt(r, Math.min(s, r.length - 6) + 6));

/* ---------- térkép ---------- */
const wide = (...stops) => ['interpolate', ['exponential', 1.7], ['zoom'], ...stops];
const cls = (...c) => ['match', ['get', 'class'], c, true, false];
const layer = (id, src, type, paint, filter, layout = {}) =>
  ({ id, type, source: 'omt', 'source-layer': src, paint, layout, ...(filter && { filter }) });
const road = (id, classes, widths, extra = 1) => // a felhajtók keskenyebbek
  layer(id, 'transportation', 'line', { 'line-width': wide(...widths.map((w, i) => i % 2 ? ['*', w * extra, ['case', ['==', ['get', 'ramp'], 1], 0.6, 1]] : w)) },
    cls(...classes), { 'line-cap': 'round', 'line-join': 'round' });
const BIG = ['motorway', 'trunk', 'primary'], MID = ['secondary', 'tertiary'], SMALL = ['minor', 'service', 'busway'];
const W_BIG = [8, 1.4, 12, 4.5, 16, 34, 18, 96], W_MID = [10, 0.8, 13, 3.5, 16, 24, 18, 68], W_SMALL = [12, 0.5, 14, 2.2, 16, 13, 18, 40];
const text = (id, src, field, size, filter, extra = {}) =>
  layer(id, src, 'symbol', { 'text-halo-width': 1.6 }, filter,
    { visibility: 'none', 'text-field': field, 'text-font': ['Noto Sans Regular'], 'text-size': size, ...extra });
const NAME = ['coalesce', ['get', 'name:hu'], ['get', 'name']];
const empty = { type: 'FeatureCollection', features: [] };
const line = pts => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } });

const routeWidth = ['interpolate', ['linear'], ['zoom'], 9, 5, 16, 13, 18, 22];
const routeLine = (id, source, paint = {}) => ({ id, type: 'line', source, layout: { 'line-join': 'round', 'line-cap': source === 'far' ? 'round' : 'butt' }, paint: { 'line-width': routeWidth, ...paint } });
const map = new maplibregl.Map({
  container: 'map', center: START, zoom: 15.5, pitch: 58, attributionControl: false, interactive: true, maxPitch: 60, fadeDuration: 0,
  style: {
    version: 8,
    glyphs: URLS.glyphs,
    sources: {
      omt: { type: 'vector', url: URLS.tiles },
      far: { type: 'geojson', data: empty },
      near: { type: 'geojson', data: empty, lineMetrics: true },
    },
    layers: [
      { id: 'land', type: 'background' },
      layer('green', 'landcover', 'fill', {}, cls('grass', 'wood', 'wetland')),
      layer('sand', 'landcover', 'fill', {}, cls('sand')),
      layer('park', 'park', 'fill', {}),
      layer('water', 'water', 'fill', {}),
      layer('river', 'waterway', 'line', { 'line-width': wide(10, 0.6, 16, 6) }),
      { ...layer('path', 'transportation', 'line', { 'line-width': wide(14, 0.6, 18, 9) }, cls('path', 'track', 'pedestrian')), minzoom: 14 },
      layer('rail', 'transportation', 'line', { 'line-width': wide(11, 0.6, 18, 7) }, cls('rail', 'transit')),
      { ...layer('house-flat', 'building', 'fill', { 'fill-opacity': 0.45 }, undefined, { visibility: 'none' }), minzoom: 14 },
      road('small-edge', SMALL, W_SMALL, 1.2),
      road('mid-edge', MID, W_MID, 1.14),
      road('big-edge', BIG, W_BIG, 1.1),
      road('small', SMALL, W_SMALL),
      road('mid', MID, W_MID),
      road('big', BIG, W_BIG),
      routeLine('far', 'far'),
      routeLine('near', 'near'),
      { ...layer('house', 'building', 'fill-extrusion', {
        // laposabb a valóságnál, hogy a házak ne takarják el az utat
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['*', 0.6, ['min', 90, ['coalesce', ['get', 'render_height'], 8]]]],
        'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['*', 0.6, ['min', 90, ['coalesce', ['get', 'render_min_height'], 0]]]],
        'fill-extrusion-opacity': 0.82, 'fill-extrusion-vertical-gradient': true,
      }, ['!=', ['get', 'hide_3d'], true]), minzoom: 14 },
      routeLine('far-through', 'far', { 'line-opacity': 0.4 }), // a házakon átderengő útvonal
      routeLine('near-through', 'near', { 'line-opacity': 0.4 }),
      text('l-road', 'transportation_name', NAME, 13, undefined, { 'symbol-placement': 'line' }),
      text('l-place', 'place', NAME, ['match', ['get', 'class'], 'city', 22, 'town', 18, 14], cls('city', 'town', 'village', 'suburb')),
    ],
  },
});
const PAINT = {
  land: ['land'], green: ['green'], sand: ['sand'], park: ['park'], water: ['water'], river: ['water'], path: ['path'], rail: ['rail'],
  'small-edge': ['edge'], 'mid-edge': ['edge'], 'big-edge': ['edge'], small: ['small'], mid: ['mid'], big: ['big'],
  house: ['house'], 'house-flat': ['house'], far: ['route'], 'far-through': ['route'], 'l-road': ['text', 'halo'], 'l-place': ['text', 'halo'],
};
/** A Nap magassága fokban az adott helyen (kb. 0,1° pontos). */
function sunAltitude(date, [lng, lat]) {
  const sin = a => Math.sin(a * RAD), cos = a => Math.cos(a * RAD);
  const d = date / 864e5 - 10957.5, g = 357.529 + 0.98560028 * d;
  const l = 280.459 + 0.98564736 * d + 1.915 * sin(g) + 0.02 * sin(2 * g), tilt = 23.439;
  const ra = Math.atan2(cos(tilt) * sin(l), cos(l)) / RAD, dec = Math.asin(sin(tilt) * sin(l)) / RAD;
  const hour = 280.46062 + 360.98564737 * d + lng - ra;
  return Math.asin(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(hour)) / RAD;
}
function applyLook(force) {
  const alt = sunAltitude(Date.now(), shown.p);
  const next = LOOKS[lookPick] ? lookPick : alt > 6 ? 'day' : alt > -6 ? 'dusk' : 'night';
  if (next === look && !force) return;
  look = next;
  document.documentElement.dataset.look = look;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).backgroundColor;
  if (!mapReady) return;
  const c = LOOKS[look];
  for (const [id, [key, halo]] of Object.entries(PAINT)) {
    const type = map.getLayer(id).type;
    map.setPaintProperty(id, (type === 'symbol' ? 'text' : type) + '-color', c[key]);
    if (halo) map.setPaintProperty(id, 'text-halo-color', c[halo]);
  }
  map.setLight({ anchor: 'map', color: '#ffffff', intensity: c.light, position: [1.3, 220, 35] });
  drawRoute(true);
}
/** Kikapcsolva csak lapos alaprajz marad, ez kíméli a telefont. */
function applyHouses() {
  if (!mapReady) return;
  const show = (id, on) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  for (const id of ['house', 'far-through', 'near-through']) show(id, houses3d);
  show('house-flat', !houses3d);
}
setInterval(applyLook, 60000);
map.touchPitch.disable();
map.keyboard.disable();
let mapReady = false;
map.once('style.load', () => { mapReady = true; applyHouses(); applyLook(true); });
map.on('error', e => {
  if (/tiles\.openfreemap/.test(e.error?.url || '') || e.sourceId === 'omt') say('A térkép nem töltődik be. Ellenőrizd az internetet.', 6000);
});

/* ---------- állapot ---------- */
let goal = null;          // {name, sub, p}
let route = null;         // {pts, cum, length, time, steps}
let fix = null;           // utolsó helyzet {p, heading, speed, acc, t, s?}
let compass = null;
let shown = { p: START, heading: 0, zoom: 15.5, s: 0 };
let follow = true;
let demo = null;
let offCount = 0, routing = 0, lastRouting = 0, routeTimer = 0;
let nearFrom = -1, nearTo = 0;

/* ---------- kiírás ---------- */
const comma = (n, d) => n.toFixed(d).replace('.', ',');
function fmt(m) {
  if (miles) {
    const mi = m / 1609.344;
    return mi < 0.1 ? Math.max(0, Math.round(m * 3.28084 / 10) * 10) + ' ft' : comma(mi, mi < 10 ? 2 : 0) + ' mi';
  }
  if (m < 995) return Math.max(0, Math.round(m / 10) * 10) + ' m';
  return comma(m / 1000, m < 9950 ? 1 : 0) + ' km';
}
function fmtTime(s) {
  const min = Math.max(1, Math.round(s / 60));
  return min < 60 ? min + ' p' : Math.floor(min / 60) + ' ó ' + (min % 60) + ' p';
}
let msgTimer = 0;
function say(t, ms = 0) {
  clearTimeout(msgTimer);
  $('msg').textContent = $('note').textContent = t;
  if (ms) msgTimer = setTimeout(() => say(''), ms);
}
function speak(t) {
  if (!voiceOn || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(t);
  u.lang = 'hu-HU';
  speechSynthesis.speak(u);
}
function renderPanel() {
  $('clear').hidden = !goal && !$('q').value;
  $('goal').hidden = $('dist').hidden = !goal;
  $('demo').hidden = !route && !demo;
  $('demo').setAttribute('aria-pressed', !!demo);
  $('voice').setAttribute('aria-pressed', voiceOn);
  $('houses').setAttribute('aria-pressed', houses3d);
  $('look').textContent = { auto: 'Szín: auto', day: 'Nappal', dusk: 'Alkony', night: 'Éjszaka' }[lookPick] || 'Szín: auto';
  for (const b of $('modes').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
}
function renderNumbers() {
  if (goal) $('dist').textContent = fmt(route ? Math.max(0, route.length - shown.s) : dist(shown.p, goal.p));
  if (!route) { $('trip').textContent = ''; return; }
  const secs = timeLeft(route, shown.s);
  $('trip').textContent = `${fmtTime(secs)}, érkezés ${new Date(Date.now() + secs * 1000).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' })}`;
  // a kanyarokat csak a hang mondja be, a képernyőn a vonal vezet
  const step = route.current = route.steps.find(x => x.s > shown.s + 4) || route.steps.at(-1);
  const d = Math.max(0, step.s - shown.s), v = fix?.speed || 0;
  if (d < Math.max(30, v * 5)) { if (step.said !== 2) { step.said = 2; speak(step.text); } }
  else if (d < Math.max(120, v * 18) && !step.said) {
    step.said = 1;
    speak(`${fmt(d).replace(' km', ' kilométer').replace(' mi', ' mérföld').replace(' ft', ' láb').replace(/ m$/, ' méter')} múlva: ${step.text}`);
  }
}
function timeLeft(r, s) {
  let sum = 0;
  r.steps.forEach((st, i) => {
    const end = r.steps[i + 1]?.s ?? r.length, len = end - st.s;
    if (end > s && len > 0) sum += st.time * Math.min(1, (end - s) / len);
  });
  return sum;
}

/* ---------- útvonaltervezés ---------- */
function decode(str) { // polyline6
  const out = []; let i = 0, lat = 0, lng = 0;
  const next = () => { let r = 0, sh = 0, b; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { lat += next(); lng += next(); out.push([lng / 1e6, lat / 1e6]); }
  return out;
}
function makeRoute(pts, steps) {
  if (pts.length < 2) throw new Error('üres útvonal');
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  return { pts, cum, length: cum.at(-1), steps: steps.map(x => ({ ...x, s: x.s ?? cum[x.i] })) };
}
async function getJSON(url, ms = 12000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { signal: c.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
const V_ANGLE = { 9: 40, 10: 90, 11: 135, 12: 180, 13: -180, 14: -135, 15: -90, 16: -40, 18: 40, 19: -40, 20: 40, 21: -40, 23: 25, 24: -25, 37: 25, 38: -25 };
const V_TEXT = {
  9: 'Tarts enyhén jobbra', 10: 'Fordulj jobbra', 11: 'Fordulj élesen jobbra', 12: 'Fordulj vissza', 13: 'Fordulj vissza', 14: 'Fordulj élesen balra',
  15: 'Fordulj balra', 16: 'Tarts enyhén balra', 17: 'Hajts fel egyenesen', 18: 'Hajts fel jobbra', 19: 'Hajts fel balra', 20: 'Hajts le jobbra', 21: 'Hajts le balra',
  22: 'Tarts egyenesen', 23: 'Tarts jobbra', 24: 'Tarts balra', 25: 'Sorolj be', 27: 'Hagyd el a körforgalmat', 28: 'Szállj fel a kompra', 29: 'Hagyd el a kompot',
  37: 'Sorolj be jobbra', 38: 'Sorolj be balra',
};
function valhallaText(m) {
  if (m.type >= 4 && m.type <= 6) return 'Megérkezés az úticélhoz' + (m.type === 5 ? ', jobb oldalon' : m.type === 6 ? ', bal oldalon' : '');
  const base = m.type <= 3 ? 'Indulj el' : m.type === 26 ? `A körforgalomban ${m.roundabout_exit_count || 1}. kijárat` : V_TEXT[m.type] || 'Haladj tovább';
  const toward = (m.sign?.exit_toward_elements || []).slice(0, 2).map(x => x.text.split('|')[0]).join(', ');
  const street = (m.begin_street_names || m.street_names || [])[0];
  return base + (street ? ': ' + street : '') + (toward ? `${street ? ',' : ':'} ${toward} felé` : '');
}
async function viaValhalla(a, b, heading) {
  const from = { lon: a[0], lat: a[1] };
  if (heading != null) { from.heading = Math.round(heading) % 360; from.heading_tolerance = 60; }
  const q = { locations: [from, { lon: b[0], lat: b[1] }], costing: mode, language: 'hu-HU', units: 'kilometers' };
  const leg = (await getJSON(URLS.valhalla + '?json=' + encodeURIComponent(JSON.stringify(q)))).trip.legs[0];
  return makeRoute(decode(leg.shape), leg.maneuvers.map(m => ({
    i: m.begin_shape_index, text: valhallaText(m), time: m.time,
    angle: V_ANGLE[m.type] || 0, round: m.type === 26, arrive: m.type >= 4 && m.type <= 6,
  })));
}
const O_TURN = {
  'uturn': [180, 'Fordulj vissza'], 'sharp right': [135, 'Fordulj élesen jobbra'], 'right': [90, 'Fordulj jobbra'], 'slight right': [40, 'Tarts enyhén jobbra'],
  'straight': [0, 'Haladj tovább egyenesen'], 'slight left': [-40, 'Tarts enyhén balra'], 'left': [-90, 'Fordulj balra'], 'sharp left': [-135, 'Fordulj élesen balra'],
};
async function viaOsrm(a, b) {
  const j = await getJSON(`${URLS.osrm}${a.join()};${b.join()}?overview=full&geometries=geojson&steps=true`);
  if (j.code !== 'Ok') throw new Error(j.code);
  const r = j.routes[0]; let s = 0;
  const steps = r.legs[0].steps.map(x => {
    const m = x.maneuver, [angle, t] = O_TURN[m.modifier] || O_TURN.straight;
    const round = /^(roundabout|rotary)$/.test(m.type), arrive = m.type === 'arrive';
    const base = arrive ? 'Megérkezés az úticélhoz' : m.type === 'depart' ? 'Indulj el' : round ? `A körforgalomban a(z) ${m.exit || 1}. kijárat` : t;
    const step = { s, angle, round, arrive, time: x.duration, text: base + (x.name && !arrive ? `: ${x.name}` : '') };
    s += x.distance;
    return step;
  });
  const out = makeRoute(r.geometry.coordinates, steps);
  const k = s ? out.length / s : 1; // a lépések hossza igazodjon a mért vonalhoz
  out.steps.forEach(x => { x.s *= k; });
  return out;
}
async function plan(again = false) {
  if (!goal) return;
  clearTimeout(routeTimer);
  const id = ++routing, from = fix?.p || shown.p;
  lastRouting = Date.now();
  if (!fix) say('Még nincs GPS, ezért a térkép közepétől tervezek.');
  else say(again ? 'Újratervezés…' : 'Útvonal tervezése…');
  let r;
  const moving = again && fix?.speed > 3 ? fix.heading : null;
  try { r = await viaValhalla(from, goal.p, moving); }
  catch (e1) {
    try { if (mode !== 'auto') throw e1; r = await viaOsrm(from, goal.p); }
    catch {
      if (id !== routing) return;
      say('Nem sikerült útvonalat tervezni. Pár másodperc múlva újrapróbálom.');
      routeTimer = setTimeout(() => plan(again), 10000);
      return;
    }
  }
  if (id !== routing) return; // közben más úticél lett
  route = r; offCount = 0; route.fromGps = !!fix;
  shown.s = fix ? matchRoute(r, fix.p).s : 0;
  if (fix) fix.s = shown.s;
  say(fix ? '' : 'Nincs GPS-jel. Koppints a térképre: a Próba gomb végigjátssza az utat.', 8000);
  drawRoute(true); renderPanel(); renderNumbers();
}

/** A közeli szakasz sűrűn frissül és elhalványul a nyílnál, a távoli csak ritkán. */
function drawRoute(force) {
  if (!mapReady) return;
  if (!route) { if (force) { map.getSource('near').setData(empty); map.getSource('far').setData(empty); } return; }
  if (!force && Math.abs(shown.s - nearFrom) < 0.5) return;
  const rest = route.length - shown.s;
  if (rest < 1) { map.getSource('near').setData(empty); map.getSource('far').setData(empty); return; }
  if (force || nearTo > route.length || (nearTo < route.length && nearTo - shown.s < 700) || shown.s < nearFrom - 60) {
    nearTo = Math.min(route.length, shown.s + 2000);
    map.getSource('far').setData(nearTo < route.length - 1 ? line(sliceRoute(route, nearTo, route.length)) : empty);
  }
  nearFrom = shown.s;
  const len = Math.max(1, nearTo - shown.s);
  map.getSource('near').setData(line(sliceRoute(route, shown.s, nearTo)));
  const c = LOOKS[look].route;
  for (const id of ['near', 'near-through']) {
    map.setPaintProperty(id, 'line-gradient', ['interpolate', ['linear'], ['line-progress'], 0, c + '00', Math.min(0.5, 45 / len), c, 1, c]);
  }
}

/* ---------- úticél ---------- */
function setGoal(g) {
  stopDemo();
  goal = g; route = null; routing++;
  $('q').value = g.name; $('q').blur();
  recents = [g, ...recents.filter(x => dist(x.p, g.p) > 30)].slice(0, 6);
  store.set('recents', recents); store.set('goal', g);
  hits = []; showList(recents); setSheet(false); recenter();
  drawRoute(true); renderPanel(); renderNumbers(); keepAwake();
  plan();
}
function clearGoal() {
  stopDemo();
  clearTimeout(routeTimer);
  goal = route = null; routing++;
  store.set('goal', null);
  $('q').value = ''; say('');
  window.speechSynthesis?.cancel();
  wakeLock?.release().catch(() => {}); wakeLock = null;
  drawRoute(true); showList(recents); renderPanel(); renderNumbers();
}

/* ---------- keresés ---------- */
function showList(items) {
  $('list').hidden = !items.length;
  $('list').replaceChildren(...items.map(g => {
    const li = document.createElement('li'), b = document.createElement('button');
    const name = document.createElement('b'), sub = document.createElement('span');
    b.type = 'button'; name.textContent = g.name; sub.textContent = g.sub || '';
    b.append(name, sub); b.onclick = () => setGoal(g);
    li.append(b);
    return li;
  }));
  renderPanel();
}
let searchId = 0, searchTimer = 0, hits = [];
const wait = ms => new Promise(r => setTimeout(r, ms));
async function viaPhoton(q, alive) {
  const u = new URL(URLS.search);
  u.search = new URLSearchParams({ q, limit: 7, lat: shown.p[1].toFixed(2), lon: shown.p[0].toFixed(2) });
  for (let n = 1; ; n++) { // a nyilvános szerver néha eldobja a kérést
    try {
      return (await getJSON(u, 5000)).features.map(({ properties: x, geometry }) => {
        const addr = [x.street, x.housenumber].filter(Boolean).join(' ');
        const name = x.name || addr || x.city || 'Névtelen hely';
        return { name, sub: [...new Set([addr, x.city || x.county, x.country])].filter(t => t && t !== name).join(', '), p: geometry.coordinates };
      });
    } catch (e) { if (n === 3 || !alive()) throw e; await wait(400 * n); }
  }
}
/** Csak a Keresés gombra: a Nominatim szabályzata tiltja a gépelés közbeni keresést. */
async function viaNominatim(q) {
  const [x, y] = shown.p, u = new URL(URLS.nominatim);
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: 7, 'accept-language': 'hu', viewbox: [x - 0.5, y + 0.35, x + 0.5, y - 0.35].map(n => n.toFixed(2)).join() });
  return (await getJSON(u, 8000)).map(r => {
    const parts = r.display_name.split(', ');
    return { name: r.name || parts.slice(0, 2).join(' '), sub: parts.slice(r.name ? 1 : 2).join(', '), p: [+r.lon, +r.lat] };
  });
}
async function search(q, submitted = false) {
  const id = ++searchId, alive = () => id === searchId;
  say('Keresés…');
  let found;
  try {
    found = submitted
      ? await Promise.any([viaPhoton(q, alive), wait(2500).then(() => { if (!alive()) throw 0; return viaNominatim(q); })])
      : await viaPhoton(q, alive);
  } catch {
    if (alive()) say(submitted ? 'A keresés most nem érhető el. Ellenőrizd az internetet.' : 'A gyorskereső nem válaszol. Nyomd meg a Keresés gombot a billentyűzeten.');
    return;
  }
  if (!alive()) return;
  searchId++; // a lassabb kereső már ne szóljon bele
  hits = found;
  showList(hits);
  say(hits.length ? '' : 'Nincs találat. Próbáld városnévvel együtt.');
}
$('q').addEventListener('input', () => {
  const q = $('q').value.trim();
  clearTimeout(searchTimer); searchId++; hits = [];
  if (q.length < 3) showList(recents);
  else searchTimer = setTimeout(() => search(q), 350);
  renderPanel();
});
$('q').addEventListener('focus', () => { if (goal) $('q').select(); });
$('search').addEventListener('submit', async e => {
  e.preventDefault();
  clearTimeout(searchTimer);
  const q = $('q').value.trim();
  if (!q) return;
  if (goal && q === goal.name) { setSheet(false); return; }
  if (hits.length) setGoal(hits[0]);
  else search(q, true); // a találatok közül koppintással választasz
});
$('clear').onclick = clearGoal;

/* ---------- GPS ---------- */
function onFix(p, heading, speed, acc) {
  const old = fix;
  if (acc > 150 && old && Date.now() - old.t < 10000) return; // pontatlan mérés
  if (speed == null) speed = old ? dist(old.p, p) / Math.max(0.5, (Date.now() - old.t) / 1000) : 0;
  if (speed > 90) speed = 0; // GPS-ugrás, nem valódi haladás
  if (speed < 0.7) speed = 0;
  if (heading == null || Number.isNaN(heading) || !speed) {
    heading = !speed ? null : old && dist(old.p, p) > 4 ? bearing(old.p, p) : old?.heading ?? null;
  }
  fix = { p, heading: heading ?? old?.heading ?? 0, speed, acc, t: Date.now() };
  if (!old && !demo) { shown.p = p; applyLook(); if ($('msg').textContent.includes('GPS')) say(''); }
  if (goal && (!route || !route.fromGps) && !demo) { if (!old) plan(); return; }
  if (!route) return;

  let m = matchRoute(route, p, shown.s - 80, shown.s + 600);
  if (m.off > 60) m = matchRoute(route, p);
  const wrongWay = mode === 'auto' && speed > 4 && Math.abs(turnBy(headingAt(route, m.s), fix.heading)) > 110;
  const limit = Math.max(mode === 'auto' ? 40 : 30, Math.min(acc, 80));
  if (m.off < limit && !wrongWay) { offCount = 0; fix.s = m.s; }
  else {
    offCount++;
    if (offCount >= 3 && Date.now() - lastRouting > 8000) plan(true);
  }
  if (route.length - m.s < 25 && m.off < 50) arrive();
}
function arrive() {
  const name = goal.name;
  clearGoal();
  say(`Megérkeztél: ${name}`, 10000);
  speak('Megérkeztél az úticélodhoz.');
}
function startGps() {
  if (!window.isSecureContext) { say('A GPS csak https:// címről megnyitva működik.'); return; }
  if (!navigator.geolocation) { say('Ez a böngésző nem tud helyzetet adni.'); return; }
  if (!fix) say('GPS-jel keresése…');
  navigator.geolocation.watchPosition(
    ({ coords: c }) => { if (!demo) onFix([c.longitude, c.latitude], c.heading, c.speed, c.accuracy); },
    e => {
      if (demo) return;
      if (e.code === 1) say('Nincs engedély a helyzetedhez. Engedélyezd a GPS-t a böngésző beállításaiban, majd töltsd újra az oldalt.');
      else if (!fix) say('Még nincs GPS-jel. Menj szabad ég alá vagy ablak közelébe.');
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function onCompass(e) {
  const h = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null);
  if (h != null) compass = norm(h + (screen.orientation?.angle ?? window.orientation ?? 0));
}
addEventListener('click', () => { // iPhone-on az iránytű csak koppintás után kérhető
  const D = window.DeviceOrientationEvent;
  if (D?.requestPermission) D.requestPermission().then(r => { if (r === 'granted') addEventListener('deviceorientation', onCompass); }).catch(() => {});
}, { once: true });
if (!window.DeviceOrientationEvent?.requestPermission) addEventListener('deviceorientationabsolute', onCompass);

let wakeLock = null;
async function keepAwake() {
  if (!goal || document.hidden || !navigator.wakeLock) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* energiatakarékos mód */ }
}
document.addEventListener('visibilitychange', keepAwake);

/* ---------- próbaút ---------- */
function startDemo() {
  if (!route) return;
  demo = { s: shown.s, real: fix };
  const v = { auto: 14, bicycle: 5, pedestrian: 1.5 }[mode];
  const tick = () => {
    if (!route) return;
    demo.s = Math.min(route.length, demo.s + v);
    onFix(pointAt(route, demo.s), headingAt(route, demo.s), v, 5);
  };
  demo.timer = setInterval(tick, 1000);
  say('Próbaút: a nyíl magától megy végig az úton.', 5000);
  tick(); renderPanel();
}
function stopDemo() {
  if (!demo) return;
  clearInterval(demo.timer);
  fix = demo.real; demo = null;
  if (fix) { shown.p = fix.p; fix.t = Date.now(); }
  renderPanel();
}
$('demo').onclick = () => { if (demo) { stopDemo(); if (goal) plan(); } else startDemo(); };

/* ---------- gombok, nagy térkép ---------- */
$('dist').onclick = () => { miles = !miles; store.set('miles', miles); renderPanel(); renderNumbers(); };
$('voice').onclick = () => { voiceOn = !voiceOn; store.set('voice', voiceOn); renderPanel(); if (voiceOn) speak('Hang bekapcsolva.'); else window.speechSynthesis?.cancel(); };
$('look').onclick = () => {
  const all = ['auto', 'day', 'dusk', 'night'];
  lookPick = all[(all.indexOf(lookPick) + 1) % 4]; store.set('look', lookPick); applyLook(true); renderPanel();
};
$('houses').onclick = () => { houses3d = !houses3d; store.set('houses3d', houses3d); applyHouses(); renderPanel(); };
$('modes').onclick = e => {
  const m = e.target.dataset.mode;
  if (!m || m === mode) return;
  mode = m; store.set('mode', m); renderPanel();
  if (goal) { stopDemo(); plan(); }
};
/* A kereső a minimapen belül nyílik, és választás után eltűnik. */
function setSheet(on) {
  $('sheet').hidden = !on; $('msg').hidden = on;
  if (on) { if (!goal) $('q').focus(); }
  else { $('q').value = goal?.name || ''; $('q').blur(); scrollTo(0, 0); }
  renderPanel();
}
$('open').onclick = () => setSheet(true);
$('close').onclick = () => setSheet(false);
addEventListener('keydown', e => { if (e.key === 'Escape') setSheet(false); });

/* Húzásra és csípésre szabadon nézelődhetsz, 8 mp után magától visszaáll. */
let backTimer = 0, held = false;
const fingers = new Set();
const labels = on => { if (mapReady) for (const id of ['l-road', 'l-place']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
function recenter() { clearTimeout(backTimer); if (!follow) labels(false); follow = true; camera(true); }
const roam = e => {
  if (!e.originalEvent) return;
  clearTimeout(backTimer); clearTimeout(press);
  if (follow) { follow = false; labels(true); }
};
for (const ev of ['dragstart', 'zoomstart', 'rotatestart']) map.on(ev, roam);
map.on('moveend', () => { if (!follow) { clearTimeout(backTimer); backTimer = setTimeout(recenter, 8000); } });
$('map').addEventListener('pointerdown', e => { fingers.add(e.pointerId); held = false; }, true);
for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, e => fingers.delete(e.pointerId), true);
map.on('click', () => { if (held) held = false; else if (!follow) recenter(); else setSheet(true); });

let press = 0, pressAt = null;
const drop = ll => setGoal({ name: 'Kijelölt pont', sub: `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`, p: [ll.lng, ll.lat] });
map.on('touchstart', e => {
  clearTimeout(press); pressAt = e.point;
  if (e.points.length === 1) press = setTimeout(() => { held = true; drop(e.lngLat); }, 600);
});
map.on('touchmove', e => { if (pressAt && e.point.dist(pressAt) > 10) clearTimeout(press); });
for (const ev of ['touchend', 'touchcancel']) map.on(ev, () => clearTimeout(press));
map.on('contextmenu', e => { if (!e.originalEvent.pointerType || e.originalEvent.pointerType === 'mouse') drop(e.lngLat); });
new ResizeObserver(() => { map.resize(); camera(true); }).observe($('mini')); // elforgatáskor

/* ---------- képkocka ---------- */
let lastCam = '';
function camera(force) {
  if (!follow || fingers.size) return; // az ujjad alatt ne mozduljon el
  const h = $('mini').clientHeight;
  const key = [shown.p[0].toFixed(6), shown.p[1].toFixed(6), shown.heading.toFixed(1), shown.zoom.toFixed(2), h].join();
  if (key === lastCam && !force) return; // álló helyzetben ne fogyassza az aksit
  lastCam = key;
  map.jumpTo({ center: shown.p, bearing: shown.heading, zoom: shown.zoom, pitch: 58, padding: { top: h * 0.5, bottom: 0, left: 0, right: 0 } });
}
const place = (el, x, y, rot) => { el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)` + (rot == null ? '' : ` rotate(${rot.toFixed(1)}deg)`); };
/** A nyílból adott égtáj felé induló sugár hol éri el a keretet? */
function edge(me, brg, w, h, pad) {
  const q = map.project(move(shown.p, brg, 40));
  const dx = q.x - me.x, dy = q.y - me.y;
  const mx = Math.min(w - pad, Math.max(pad, me.x)), my = Math.min(h - pad, Math.max(pad, me.y));
  const tx = dx > 0 ? (w - pad - mx) / dx : dx < 0 ? (pad - mx) / dx : Infinity;
  const ty = dy > 0 ? (h - pad - my) / dy : dy < 0 ? (pad - my) / dy : Infinity;
  const t = Math.min(tx, ty);
  let x = mx, y = my;
  if (Number.isFinite(t)) { x += dx * t; y += dy * t; }
  // a lekerekített sarkoknál az íven maradjon
  const right = x > w / 2, low = y > h / 2, rad = low && !right ? 8 : 34;
  const cx = right ? w - rad : rad, cy = low ? h - rad : rad;
  if ((right ? x > cx : x < cx) && (low ? y > cy : y < cy)) {
    const l = Math.hypot(x - cx, y - cy) || 1;
    x = cx + (x - cx) / l * rad; y = cy + (y - cy) / l * rad;
  }
  return [x, y];
}
function overlay() {
  const w = $('mini').clientWidth, h = $('mini').clientHeight, pad = 0;
  const me = map.project(shown.p);
  place($('me'), me.x, me.y, shown.heading - map.getBearing());
  place($('north'), ...edge(me, 0, w, h, pad));
  if (!goal) return;
  const d = dist(shown.p, goal.p), g = map.project(goal.p);
  const inside = d < 4000 && Math.abs(turnBy(map.getBearing(), bearing(shown.p, goal.p))) < 100 && g.x > pad && g.x < w - pad && g.y > pad && g.y < h - pad;
  place($('goal'), ...(inside || (!follow && g.x > 0 && g.x < w && g.y > 0 && g.y < h) ? [g.x, g.y] : edge(me, bearing(shown.p, goal.p), w, h, pad)));
}
let prev = performance.now(), lastSlow = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.2, (now - prev) / 1000), k = 1 - Math.exp(-dt * 4);
  prev = now;
  if (fix) {
    const ahead = fix.speed * Math.min(1.5, (Date.now() - fix.t) / 1000); // két mérés között továbbgurul
    let want;
    if (route && fix.s != null && offCount < 2) {
      const s = Math.min(route.length, fix.s + ahead), gap = s - shown.s;
      if (Math.abs(gap) > 250) shown.s = s;
      else if (gap > 0 || gap < -12) shown.s += gap * k;
      shown.p = mix(shown.p, pointAt(route, shown.s), Math.abs(gap) > 250 ? 1 : 1 - Math.exp(-dt * 10));
      want = fix.speed || compass == null ? headingAt(route, shown.s) : compass;
    } else {
      const to = move(fix.p, fix.heading, ahead);
      shown.p = dist(shown.p, to) > 300 ? to : mix(shown.p, to, k);
      want = fix.speed || compass == null ? fix.heading : compass;
    }
    shown.heading = norm(shown.heading + turnBy(shown.heading, want) * k * 0.8);
    const z = 16.6 - Math.min(1.7, fix.speed / 20);
    shown.zoom += (z - shown.zoom) * (1 - Math.exp(-dt));
  } else if (route) {
    shown.p = pointAt(route, 0);
    shown.heading = headingAt(route, 0);
  }
  camera(); overlay();
  if (now - lastSlow > 120) { lastSlow = now; drawRoute(false); renderNumbers(); }
}

/* ---------- indulás ---------- */
showList(recents);
renderPanel(); renderNumbers();
requestAnimationFrame(frame);
startGps();
const saved = store.get('goal', null);
if (saved?.p) setGoal(saved);
else if (!$('msg').textContent || window.isSecureContext) say('Koppints a térképre, és add meg az úticélt', 7000);
setTimeout(() => $('flash').classList.add('off'), 7000);
