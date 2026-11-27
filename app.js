// Inspection Route: the page. Reads addresses off scans, finds them on the map, orders the day.
'use strict';
const $ = s => document.querySelector(s);
const el = (tag, props, ...kids) => {
  const n = document.createElement(tag);
  for (const k in props || {}) { if (k === 'class') n.className = props[k]; else if (k in n) n[k] = props[k]; else n.setAttribute(k, props[k]); }
  for (const c of kids) if (c != null) n.append(c);
  return n;
};
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
const ICON = {
  nav: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11l18-8-8 18-2-8z"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12l5 5 9-10"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 14l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 10l6 6 6-6"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>'
};
const icon = name => { const s = el('span'); s.innerHTML = ICON[name]; return s.firstChild; };

const DEF = { stops: [], start: { mode: 'gps', addr: '' }, end: { mode: 'best', addr: '' }, home: '', area: '', maps: 'auto', mins: 30, depart: '', route: null, cities: [], routes: [], log: [] };
let S = Object.assign({}, DEF, LS.get('ir.state', {}));
let GEO = LS.get('ir.geo', {});
let geom = null, busy = false, editing = null, map = null, layer = null;
const save = () => LS.set('ir.state', S);
const uid = () => Math.random().toString(36).slice(2, 9);

function say(msg, bad) { const s = $('#status'); s.textContent = msg || ''; s.className = bad ? 'bad' : ''; }
// The app plans the best route by itself after every change; the person only adjusts if they want to.
let wantPlan = false, apTimer = 0;
function queuePlan(ms) { wantPlan = true; clearTimeout(apTimer); apTimer = setTimeout(autoPlan, ms || 700); }
function autoPlan() {
  if (!wantPlan) return;
  if (busy || reading || locating || document.querySelector('dialog[open]') || S.stops.some(s => s.status === 'pending')) { clearTimeout(apTimer); apTimer = setTimeout(autoPlan, 800); return; }
  wantPlan = false; if (S.stops.some(inTrip)) plan(true, true);
}
function changed() { S.route = null; geom = null; save(); render(); queuePlan(); }
// City routes: with cities picked, only their stops are planned; the rest wait on the list.
const tcase = c => c.toLowerCase().replace(/\b[a-z]/g, x => x.toUpperCase());
const cityFromAddr = a => { const m = /,\s*([A-Za-z][A-Za-z .'-]+?),\s*(?:[A-Z]{2}\b|\d{5})/.exec(a || ''); return m ? tcase(m[1].trim()) : ''; };
const cityOf = s => s.city || 'Other';
// Custom routes: each stop can be put on Route 1, 2, 3…; with a route picked, only its stops are planned.
const inTrip = s => s.status === 'ok' && s.rt !== -1 && (S.routes.length ? S.routes.includes(s.rt || 0) : (!S.cities.length || S.cities.includes(cityOf(s))));
// Pages no address could be read from, each kept with a small picture so it is clear which sheet it was.
let MISS = LS.get('ir.miss', []);
const saveMiss = () => { MISS = MISS.slice(-20); LS.set('ir.miss', MISS); };
function addMiss(name, cv) {
  let img = '';
  try { if (cv) { const k = Math.min(1, 800 / cv.width), c = el('canvas', { width: Math.round(cv.width * k), height: Math.round(cv.height * k) }); c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height); img = c.toDataURL('image/jpeg', 0.55); } } catch (e) {}
  MISS.push({ id: uid(), name, img }); saveMiss();
}
let lastTot = null;

/* ---------- finding places ---------- */
let lastNom = 0;
async function getJSON(url, ms) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms || 12000);
  try { const r = await fetch(url, { signal: c.signal, headers: { Accept: 'application/json' } }); if (!r.ok) throw new Error(r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
async function geocode(addr) {
  let q = Core.clean(addr).replace(/[,\s]+(?:Apt|Apartment|Unit|Ste|Suite|Bldg|Lot|#)\.?\s*#?\s*[A-Za-z0-9-]+/i, '');
  if (S.area && !/\b[A-Z]{2}\b[\s,]+\d{5}/.test(q) && !/,/.test(q)) q += ', ' + S.area;
  const k = Core.key(q);
  if (GEO[k]) return GEO[k];
  let hit = null;
  try {
    const wait = lastNom + 1100 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastNom = Date.now();
    const j = await getJSON('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=' + encodeURIComponent(q));
    if (j && j[0]) { const a = j[0].address || {}; hit = { lat: +j[0].lat, lon: +j[0].lon, city: a.city || a.town || a.village || a.hamlet || a.municipality || '' }; }
  } catch (e) {}
  if (!hit) try {
    const j = await getJSON('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q));
    const f = j && j.features && j.features[0];
    if (f) hit = { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], city: (f.properties && f.properties.city) || '' };
  } catch (e) {}
  if (!hit) { // a misread city can sink the search: the street and ZIP alone are enough
    const zip = /\b\d{5}\b(?!.*\b\d{5}\b)/.exec(q), street = q.split(',')[0];
    if (zip && street !== q && Core.key(street + zip[0]) !== k) { const h2 = await geocode(street + ', ' + zip[0]); if (h2) hit = h2; }
  }
  if (hit) { GEO[k] = hit; LS.set('ir.geo', GEO); }
  return hit;
}
let locating = false;
async function locateAll() {
  if (locating) return; locating = true;
  for (;;) {
    const s = S.stops.find(x => x.status === 'pending'); if (!s) break;
    say('Finding ' + s.addr + ' on the map…');
    const hit = await geocode(s.addr);
    if (hit) { s.lat = hit.lat; s.lon = hit.lon; s.status = 'ok'; s.city = cityFromAddr(s.addr) || tcase(hit.city || ''); } else s.status = 'fail';
    save(); render();
  }
  locating = false;
  const bad = S.stops.filter(s => s.status === 'fail').length;
  say(bad ? bad + ' address' + (bad > 1 ? 'es' : '') + ' not found. Tap the pencil to fix.' : '', bad);
}

/* ---------- reading documents ---------- */
function loadScript(src) { return new Promise((ok, no) => { const s = el('script', { src }); s.onload = ok; s.onerror = () => no(new Error('Could not load ' + src)); document.head.append(s); }); }
let ocrWorker = null;
async function ocr(source, name) {
  if (!self.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
  if (!ocrWorker) ocrWorker = await Tesseract.createWorker('eng', 1, { logger: m => { if (m.status === 'recognizing text') say('Reading ' + ocrWorker._name + '… ' + Math.round(m.progress * 100) + '%'); } });
  ocrWorker._name = name;
  const r = await ocrWorker.recognize(source);
  return r.data.text;
}
// Phone photos and camera frames read far better when brought to one working size in grey with more contrast.
function sharpen(src, w, h) {
  const k = 2600 / Math.max(w, h), c = el('canvas', { width: Math.round(w * k), height: Math.round(h * k) }), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
  try {
    const im = x.getImageData(0, 0, c.width, c.height), d = im.data;
    for (let i = 0; i < d.length; i += 4) { let v = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114 - 128) * 1.4 + 128; v = v < 0 ? 0 : v > 255 ? 255 : v; d[i] = d[i + 1] = d[i + 2] = v; }
    x.putImageData(im, 0, 0);
  } catch (e) {}
  return c;
}
async function imageCanvas(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) { bmp = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That file is not a picture this browser can open.')); i.src = URL.createObjectURL(file); }); }
  return sharpen(bmp, bmp.width, bmp.height);
}
async function pdfPages(file) {
  if (!self.pdfjsLib) { await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'); pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; }
  const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise, out = [];
  for (let p = 1; p <= Math.min(doc.numPages, 40); p++) {
    say('Reading ' + file.name + ', page ' + p + ' of ' + doc.numPages + '…');
    const page = await doc.getPage(p), tc = await page.getTextContent();
    let text = tc.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join(''), cv = null;
    if (text.replace(/\s/g, '').length < 40) { // a scan: no text inside, so read the picture
      const vp = page.getViewport({ scale: 2 }), c = el('canvas', { width: vp.width, height: vp.height });
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      text = await ocr(c, file.name + ' p' + p); cv = c;
    }
    out.push({ text, cv, page, name: doc.numPages > 1 ? file.name + ', page ' + p : file.name });
  }
  return out;
}
function addStop(addr, o) {
  const k = Core.key(addr);
  if (S.home && Core.key(S.home) === k) return null;
  const same = S.stops.find(s => Core.key(s.addr) === k); if (same) return same;
  const s = Object.assign({ id: uid(), addr: Core.clean(addr), label: '', kind: 'insp', pin: 'any', mins: S.mins, status: 'pending', done: false, src: '', alts: [], rt: 0 }, o || {});
  S.stops.push(s); return s;
}
const queue = []; let reading = false, tally = { added: 0, missed: [] };
function importFiles(list) { const f = [...list]; if (!f.length) return; queue.push(...f); if (!reading) drain(); }
async function readOne(f) {
  say('Reading ' + f.name + (queue.length ? ' (' + queue.length + ' more waiting)…' : '…'));
  const isPdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name), isText = /^text\//.test(f.type) || /\.(txt|csv)$/i.test(f.name);
  if (isText) {
    for (const line of (await f.text()).split(/\n/)) {
      const c = Core.findAddresses(line)[0], a = c ? c.addr : (/\d/.test(line) && line.trim().length > 8 ? line.replace(/"/g, '').trim() : '');
      if (a && addStop(a, { src: f.name })) tally.added++;
    }
    return;
  }
  let pages;
  if (isPdf) pages = await pdfPages(f); else { const cv = await imageCanvas(f); pages = [{ text: await ocr(cv, f.name), cv, name: f.name }]; }
  for (const pg of pages) {
    const text = pg.text, c = Core.findAddresses(text);
    if (!c.length) {
      if (!pg.cv && pg.page) try { const vp = pg.page.getViewport({ scale: 1.3 }); pg.cv = el('canvas', { width: vp.width, height: vp.height }); await pg.page.render({ canvasContext: pg.cv.getContext('2d'), viewport: vp }).promise; } catch (e) {}
      addMiss(pg.name, pg.cv); tally.missed.push(pg.name); continue;
    }
    const before = S.stops.length, file = /File\s*(?:Number|No\.?|#)\s*[:;]?\s*#?\s*(\d{3,})/i.exec(text);
    addStop(c[0].addr, { src: f.name, label: file ? 'File ' + file[1] : '', alts: c.slice(1, 5).map(x => x.addr) });
    if (S.stops.length > before) tally.added++;
  }
}
async function drain() {
  reading = true; tally = { added: 0, missed: [] }; render();
  while (queue.length) {
    const f = queue.shift();
    try { await readOne(f); } catch (e) { tally.missed.push(f.name); addMiss(f.name, null); console.warn(e); }
    S.route = null; geom = null; save(); render(); locateAll();
  }
  reading = false; render(); queuePlan(300);
  await locateAll(); while (locating) await new Promise(r => setTimeout(r, 300));
  const { added, missed } = tally;
  if (missed.length) say('No address read on ' + missed.length + ' page' + (missed.length > 1 ? 's' : '') + '. ' + (missed.length > 1 ? 'They are' : 'It is') + ' at the top of the stop list with a picture.', true);
  else if (!$('#status').className) say(added ? added + ' stop' + (added > 1 ? 's' : '') + ' added.' : 'Those stops were already on the list.');
}

/* ---------- scanning page after page ---------- */
let camStream = null, camCount = 0, scanNo = 0;
let camNative = false, camList = [], camId = '';
const CAMWANT = { width: { ideal: 3840 }, height: { ideal: 2160 } };
const camNum = d => { const m = /(\d+)\s*,\s*facing/i.exec(d.label) || /\s(\d+)\b/.exec(d.label); return m ? +m[1] : 99; }; // "camera2 0, facing back" is camera 0
async function openLens(id) { // swap to one named camera; the old one must be let go first on most phones
  if (camStream) camStream.getTracks().forEach(t => t.stop());
  try { return await navigator.mediaDevices.getUserMedia({ audio: false, video: Object.assign({ deviceId: { exact: id } }, CAMWANT) }); }
  catch (e) { return await navigator.mediaDevices.getUserMedia({ audio: false, video: Object.assign({ facingMode: { ideal: 'environment' } }, CAMWANT) }); }
}
// Phones with several rear cameras often hand over the ultrawide. Pick the main one: the lens he chose last time,
// else a rear camera not named ultra/wide/tele/macro, lowest number first (Android calls the main one "camera2 0, facing back").
async function mainCamera(st) {
  camStream = st;
  try {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.deviceId);
    const back = all.filter(d => /back|rear|environment/i.test(d.label));
    camList = (back.length ? back : all).slice().sort((a, b) => camNum(a) - camNum(b));
    const cur = st.getVideoTracks()[0].getSettings().deviceId || '', saved = LS.get('ir.cam', '');
    const main = camList.find(d => d.deviceId === saved) || camList.find(d => !/ultra|wide|tele|macro|depth/i.test(d.label)) || camList[0];
    camId = cur;
    if (back.length > 1 && main && main.deviceId !== cur) { camStream = await openLens(main.deviceId); camId = camStream.getVideoTracks()[0].getSettings().deviceId || main.deviceId; }
  } catch (e) {}
  return camStream;
}
function showCam(st) {
  camStream = st;
  try { // sharpest picture, and never zoomed out wider than 1x
    const tr = st.getVideoTracks()[0], cap = tr.getCapabilities && tr.getCapabilities(), set = tr.getSettings ? tr.getSettings() : {};
    if (cap && cap.width && cap.height) tr.applyConstraints({ width: { ideal: cap.width.max }, height: { ideal: cap.height.max } }).catch(() => {});
    if (cap && cap.zoom && set.zoom < 1 && cap.zoom.max >= 1) tr.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {});
  } catch (e) {}
  $('#camlens').hidden = camList.length < 2;
  const v = $('#camvideo'); v.srcObject = st; const p = v.play(); if (p && p.catch) p.catch(() => {});
}
function openCam() {
  const md = navigator.mediaDevices, dlg = $('#camdlg');
  md.getUserMedia({ audio: false, video: Object.assign({ facingMode: { ideal: 'environment' } }, CAMWANT) })
    .catch(e => (e && e.name === 'OverconstrainedError') ? md.getUserMedia({ audio: false, video: true }) : Promise.reject(e))
    .then(mainCamera)
    .then(st => { camCount = 0; $('#camcount').textContent = 'No pages yet'; dlg.showModal(); showCam(st); })
    .catch(e => {
      if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
      camNative = true;
      say('The live camera view is not available here (' + ((e && e.name) || 'blocked') + '). Tap Scan pages again to use the phone camera.', true);
    });
}
async function nextLens() { // cycle the rear cameras and remember the choice on this phone
  if (camList.length < 2) return;
  const i = camList.findIndex(d => d.deviceId === camId), next = camList[(i + 1) % camList.length], b = $('#camlens');
  b.disabled = true;
  try { const st = await openLens(next.deviceId); camId = st.getVideoTracks()[0].getSettings().deviceId || next.deviceId; LS.set('ir.cam', camId); showCam(st); }
  catch (e) { say('Could not switch camera.', true); }
  b.disabled = false;
}
async function shoot() {
  const v = $('#camvideo'), b = $('#shutter'); if (!camStream || !v.videoWidth) return;
  b.disabled = true; v.classList.add('flash'); let blob = null;
  // Android: a full-size still when the phone gives one within 3 s, otherwise the frame on screen (also the iPhone path).
  try { if (self.ImageCapture) blob = await Promise.race([new ImageCapture(camStream.getVideoTracks()[0]).takePhoto(), new Promise(r => setTimeout(() => r(null), 3000))]); } catch (e) {}
  if (blob && !blob.size) blob = null;
  if (!blob) { const c = el('canvas', { width: v.videoWidth, height: v.videoHeight }); c.getContext('2d').drawImage(v, 0, 0); blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92)); }
  camCount++; $('#camcount').textContent = camCount + ' page' + (camCount > 1 ? 's' : '') + ' scanned';
  importFiles([new File([blob], 'Scan ' + (++scanNo) + '.jpg', { type: 'image/jpeg' })]);
  setTimeout(() => { v.classList.remove('flash'); b.disabled = false; }, 250);
}
// The tile is a real camera input. Where a live view works, show that instead; otherwise the tap opens the phone's own camera.
const liveCam = () => !camNative && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && $('#camdlg').showModal;
$('#scanbtn').addEventListener('click', e => { if (liveCam()) { e.preventDefault(); openCam(); } }); $('#shutter').onclick = shoot; $('#camlens').onclick = nextLens; $('#camdone').onclick = () => $('#camdlg').close();
$('#camdlg').addEventListener('close', () => { if (camStream) camStream.getTracks().forEach(t => t.stop()); camStream = null; $('#camvideo').srcObject = null; });

/* ---------- planning ---------- */
function myLocation() {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error());
    navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lon: p.coords.longitude }), no, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}
async function endpoint(e, isStart, auto) {
  const what = isStart ? 'start' : 'finish';
  if (e.mode === 'gps') {
    try { const p = await myLocation(); return Object.assign(p, { label: 'Where you are', addr: p.lat.toFixed(6) + ',' + p.lon.toFixed(6) }); }
    catch (x) { say('Could not get your location. Choose Home or Address for the start.', true); return null; }
  }
  const addr = e.mode === 'home' ? S.home : e.addr;
  if (!addr) {
    if (auto) say(e.mode === 'home' ? 'Add your home address and the route plans itself.' : 'Add the ' + what + ' address and the route plans itself.');
    else if (e.mode === 'home') { say('Type your home address first.', true); $('#homeaddr').focus(); } else say('Type the ' + what + ' address.', true);
    return null;
  }
  const hit = await geocode(addr);
  if (!hit) { say('Could not find the ' + what + ' address: ' + addr, true); return null; }
  return { lat: hit.lat, lon: hit.lon, label: e.mode === 'home' ? 'Home' : addr, addr };
}
async function matrix(pts) {
  const n = pts.length, D = [], M = []; let approx = false, j = null;
  if (n > 1 && n <= 100) try {
    j = await getJSON('https://router.project-osrm.org/table/v1/driving/' + pts.map(p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6)).join(';') + '?annotations=duration,distance', 20000);
    if (j.code !== 'Ok') j = null;
  } catch (e) { j = null; }
  for (let a = 0; a < n; a++) { D.push([]); M.push([]);
    for (let b = 0; b < n; b++) {
      let d = j && j.durations[a][b], m = j && j.distances && j.distances[a][b];
      if (d == null || m == null) { m = Core.haversine(pts[a], pts[b]) * 1.35; d = m / 15.6; if (a !== b) approx = true; } // straight line, about 35 mph
      D[a].push(d); M[a].push(m);
    } }
  return { D, M, approx };
}
async function plan(solve, auto) {
  if (busy || reading) return;
  const ok = S.stops.filter(inTrip), rest = S.stops.filter(s => !inTrip(s)), lost = rest.filter(s => s.status === 'fail').length;
  if (!ok.length) { say('Add a stop first.', true); return; }
  wantPlan = false; busy = true; render(); say('Finding the best route…');
  try {
    const st = await endpoint(S.start, true, auto); if (!st) return;
    let en = null; if (S.end.mode !== 'best') { en = await endpoint(S.end, false, auto); if (!en) return; }
    const pts = [st, ...ok, ...(en ? [en] : [])], { D, M, approx } = await matrix(pts), endIdx = en ? ok.length + 1 : null;
    const order = solve ? Core.orderStops(D, ok.map(s => s.pin), endIdx) : ok.map((_, i) => i + 1);
    let prev = 0; const legs = [];
    for (const i of order) { legs.push({ dur: D[prev][i], dist: M[prev][i] }); prev = i; }
    S.stops = [...order.map(i => ok[i - 1]), ...rest];
    S.route = { legs, endLeg: en ? { dur: D[prev][endIdx], dist: M[prev][endIdx] } : null, approx, start: st, end: en };
    geom = null; save();
    say(approx ? 'Drive times are estimates: the routing service did not answer.' : (lost ? lost + ' stop' + (lost > 1 ? 's' : '') + ' left out: address not found.' : ''), approx || lost);
    drawRoadLine([st, ...S.stops.filter(inTrip), ...(en ? [en] : [])]);
  } finally { busy = false; render(); }
}
async function drawRoadLine(pts) {
  if (pts.length < 2 || pts.length > 100) return;
  try {
    const j = await getJSON('https://router.project-osrm.org/route/v1/driving/' + pts.map(p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6)).join(';') + '?overview=full&geometries=geojson', 20000);
    if (j.code === 'Ok' && S.route) { geom = j.routes[0].geometry.coordinates.map(c => [c[1], c[0]]); drawMap(); }
  } catch (e) {}
}

/* ---------- navigation links ---------- */
function mapsApp() {
  if (S.maps !== 'auto') return S.maps;
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'geo';
  if (/iPhone|iPad|iPod|Macintosh/i.test(ua)) return 'apple';
  return 'google';
}
function navLink(s) {
  const a = encodeURIComponent(s.addr);
  switch (mapsApp()) {
    case 'geo': return 'geo:0,0?q=' + a;
    case 'apple': return 'https://maps.apple.com/?daddr=' + a + '&dirflg=d';
    case 'waze': return 'https://waze.com/ul?ll=' + s.lat + '%2C' + s.lon + '&navigate=yes';
    default: return 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + a;
  }
}
function wholeLink() {
  const ok = S.stops.filter(s => inTrip(s) && !s.done); if (!S.route || !ok.length) return '';
  const end = S.route.end, pts = ok.map(s => s.addr), dest = end ? end.addr : pts.pop();
  if (pts.length > 9) return '';
  let u = 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + encodeURIComponent(dest);
  if (S.start.mode !== 'gps') u += '&origin=' + encodeURIComponent(S.route.start.addr);
  if (pts.length) u += '&waypoints=' + encodeURIComponent(pts.join('|'));
  return u;
}

/* ---------- drawing ---------- */
function setSeg(id, v) { for (const b of $(id).children) b.setAttribute('aria-pressed', b.dataset.v === v); }
const clock = t => t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function render() {
  setSeg('#startseg', S.start.mode); setSeg('#endseg', S.end.mode);
  $('#startaddr').hidden = S.start.mode !== 'addr'; $('#endaddr').hidden = S.end.mode !== 'addr';
  if (document.activeElement !== $('#startaddr')) $('#startaddr').value = S.start.addr;
  if (document.activeElement !== $('#endaddr')) $('#endaddr').value = S.end.addr;
  if (document.activeElement !== $('#homeaddr')) $('#homeaddr').value = S.home;
  if (document.activeElement !== $('#depart')) $('#depart').value = S.depart;
  $('#endhint').textContent = S.end.mode === 'best' ? 'The day ends at whichever stop makes the shortest drive.' : (S.end.mode === 'home' ? (S.home ? '' : 'Type your home address below.') : '');

  const counts = {}, rc = {}; for (const s of S.stops) if (s.status === 'ok') { counts[cityOf(s)] = (counts[cityOf(s)] || 0) + 1; if (s.rt > 0) rc[s.rt] = (rc[s.rt] || 0) + 1; }
  const names = Object.keys(counts).sort(), cityCount = names.length, rts = Object.keys(rc).map(Number).sort((a, b) => a - b), cb = $('#cities');
  S.cities = S.cities.filter(c => counts[c]); S.routes = S.routes.filter(r => rc[r]);
  const maxRt = Math.min(12, Math.max(3, (rts[rts.length - 1] || 0) + 1));
  const okCount = S.stops.filter(s => s.status === 'ok').length;
  cb.hidden = cityCount < 2 && !rts.length && okCount < 4; cb.textContent = '';
  if (!cb.hidden) {
    const chip = (text, on, fn, cls) => { const b = el('button', { type: 'button', class: 'cbtn ' + (cls || '') }, text); b.setAttribute('aria-pressed', on); b.onclick = fn; cb.append(b); };
    chip('All stops (' + okCount + ')', !S.cities.length && !S.routes.length, () => { S.cities = []; S.routes = []; changed(); });
    for (const r of rts) chip('Route ' + r + ' (' + rc[r] + ')', S.routes.includes(r), () => { S.cities = []; S.routes = S.routes.includes(r) ? S.routes.filter(x => x !== r) : [...S.routes, r]; changed(); }, 'rt r' + ((r - 1) % 6 + 1));
    if (cityCount > 1) for (const c of names) chip(c + ' (' + counts[c] + ')', !S.routes.length && S.cities.includes(c), () => { S.routes = []; S.cities = S.cities.includes(c) ? S.cities.filter(x => x !== c) : [...S.cities, c]; changed(); });
  }
  if (okCount >= 4) { const b = el('button', { type: 'button', class: 'cbtn sug' }, 'Suggest routes'); b.onclick = openSuggest; cb.append(b); }
  const mb = $('#misses'); mb.textContent = ''; mb.hidden = !MISS.length;
  for (const m of MISS) {
    const pic = m.img ? el('img', { src: m.img, alt: 'The page that could not be read' }) : el('div', { class: 'nopic' }, '?');
    const type = el('button', { type: 'button', class: 'btn go' }, 'Type address'), drop = el('button', { type: 'button', class: 'btn' }, 'Dismiss');
    type.onclick = pic.onclick = () => openStop(null, null, m); drop.onclick = () => { MISS = MISS.filter(x => x !== m); saveMiss(); render(); };
    mb.append(el('div', { class: 'miss' }, pic, el('div', { class: 'body' }, el('div', { class: 'name' }, m.name), el('div', { class: 'addr' }, 'No address could be read on this page.'), el('div', { class: 'dlgacts' }, type, drop))));
  }
  const list = $('#stops'); list.textContent = '';
  let t = new Date(); if (S.depart) { const [h, m] = S.depart.split(':'); t.setHours(+h, +m, 0, 0); }
  let n = 0, drive = 0, dist = 0, there = 0;
  S.stops.forEach((s, i) => {
    const on = inTrip(s), leg = S.route && on ? S.route.legs[n] : null;
    if (on) n++;
    let meta = '', arr = '';
    if (s.status === 'pending') meta = 'Finding it on the map…';
    else if (s.status === 'fail') meta = 'Address not found. Tap the pencil to fix it.';
    else if (s.rt === -1) meta = 'Skipped today';
    else if (!on) meta = 'Not on this trip';
    else if (leg) { t = new Date(t.getTime() + leg.dur * 1000); drive += leg.dur; dist += leg.dist; there += s.mins * 60;
      meta = Core.fmtDur(leg.dur) + ' drive · ' + Core.fmtDist(leg.dist) + ' · '; arr = 'arrive ' + clock(t); t = new Date(t.getTime() + s.mins * 60000); }
    const chips = el('div', { class: 'chips' });
    if (s.status === 'ok') { const sel = el('select', { class: 'rsel', title: 'Put this stop on a route' }); sel.setAttribute('aria-label', 'Route for this stop');
      for (let r = 0; r <= Math.max(maxRt, s.rt || 0); r++) sel.append(el('option', { value: String(r), selected: (s.rt || 0) === r }, r ? 'Route ' + r : 'No route'));
      sel.append(el('option', { value: '-1', selected: s.rt === -1 }, 'Skip today'));
      sel.onchange = () => { s.rt = +sel.value; changed(); }; chips.append(sel); }
    if ((S.cities.length !== 1 || S.routes.length) && s.city && cityCount > 1) chips.append(el('span', { class: 'chip' }, s.city));
    if (s.kind === 'extra') chips.append(el('span', { class: 'chip warn' }, 'Other stop'));
    if (s.pin !== 'any') chips.append(el('span', { class: 'chip' }, s.pin === 'first' ? 'First' : 'Last'));
    if (s.src && !/\d{5}/.test(s.addr) && !/,/.test(s.addr)) chips.append(el('span', { class: 'chip bad' }, 'No city read: check'));
    if (s.src) chips.append(el('span', { class: 'chip' }, s.src.length > 22 ? s.src.slice(0, 20) + '…' : s.src));
    const go = el('a', { class: 'btn go' + (s.status === 'ok' ? '' : ' off'), href: s.status === 'ok' ? navLink(s) : '#', target: '_blank', rel: 'noopener' }, icon('nav'), 'Navigate');
    const mk = (ic, title, fn, cls, dis) => { const b = el('button', { class: 'btn ' + (cls || ''), type: 'button', title, disabled: !!dis }, icon(ic)); b.setAttribute('aria-label', title); b.onclick = fn; return b; };
    list.append(el('li', { class: 'stop' + (s.done ? ' done' : '') + (s.kind === 'extra' ? ' extra' : '') + (s.status === 'fail' ? ' fail' : '') + (s.status === 'ok' && !on ? ' off' : '') + (s.rt > 0 ? ' r' + ((s.rt - 1) % 6 + 1) : '') },
      el('div', { class: 'badge' }, on ? String(n) : (s.status === 'fail' ? '!' : s.status === 'ok' ? '·' : '…')),
      el('div', { class: 'body' },
        el('div', { class: 'name' }, s.label || s.addr), s.label ? el('div', { class: 'addr' }, s.addr) : null,
        el('div', { class: 'meta' }, meta, arr ? el('span', { class: 'arr' }, arr) : null), chips.children.length ? chips : null),
        el('div', { class: 'acts' }, go,
          mk('ok', s.done ? 'Mark not done' : 'Mark done', () => { s.done = !s.done; save(); render(); }, s.done ? 'on' : ''),
          mk('up', 'Move earlier', () => move(i, -1), '', i === 0 || busy),
          mk('down', 'Move later', () => move(i, 1), '', i === S.stops.length - 1 || busy),
          mk('edit', 'Edit', () => openStop(s)))));
  });
  $('#emptyhint').hidden = S.stops.length > 0;
  const er = $('#endrow'), tot = $('#totals'); er.hidden = tot.hidden = !S.route;
  if (S.route) {
    er.textContent = ''; tot.textContent = '';
    if (S.route.endLeg) { const e = S.route.endLeg; t = new Date(t.getTime() + e.dur * 1000); drive += e.dur; dist += e.dist;
      er.append(el('span', {}, 'Finish: ' + S.route.end.label), el('span', {}, Core.fmtDur(e.dur) + ' · ' + clock(t))); }
    else er.append(el('span', {}, 'Finish at the last stop'), el('span', {}, 'done ' + clock(t)));
    const miles = (dist / 1609.344).toFixed(1) + ' miles';
    const stat = (big, small, cls) => el('div', { class: 'stat ' + cls }, el('b', {}, big), el('span', {}, small));
    tot.append(stat(String(n), n > 1 ? 'stops' : 'stop', 't2'), stat((dist / 1609.344).toFixed(1), 'miles', 't1'), stat(Core.fmtDur(drive), 'driving', 't3'));
    lastTot = { n, dist, drive };
    $('#sum').textContent = n + ' stop' + (n > 1 ? 's' : '') + ' · ' + miles + ' · ' + Core.fmtDur(drive) + ' driving';
    tot.title = 'Plus ' + Core.fmtDur(there) + ' at the stops';
  }
  $('#sum').hidden = !S.route;
  $('#listacts').hidden = !S.stops.length && !S.log.length;
  $('#donebtn').hidden = !S.route; $('#clearbtn').hidden = !S.stops.length; $('#logbtn').hidden = !S.log.length;
  const w = wholeLink(); $('#wholebtn').hidden = !w; if (w) $('#wholebtn').href = w;
  const pb = $('#planbtn'); pb.disabled = busy || reading || !S.stops.some(inTrip);
  pb.textContent = reading ? 'Reading pages…' : busy ? 'Finding the best route…' : (S.route ? 'Plan best route again' : 'Plan best route');
  drawMap();
}
function move(i, d) { const j = i + d; if (j < 0 || j >= S.stops.length) return; [S.stops[i], S.stops[j]] = [S.stops[j], S.stops[i]]; const had = !!S.route; S.route = null; geom = null; save(); render(); if (had) plan(false); }
const WIDE = matchMedia('(min-width:900px)');
WIDE.addEventListener && WIDE.addEventListener('change', () => render());
function drawMap() {
  if (!self.L) { $('#mapwrap').hidden = true; return; }
  // Once a route is planned, a phone shows the map above the stop list (a wide screen keeps it alongside).
  const slot = $('#mapslot'), mw = $('#mapwrap'), top = !!S.route && !WIDE.matches, home = top ? slot : $('main');
  slot.hidden = !top;
  if (mw.parentNode !== home) { home.append(mw); if (map) map.invalidateSize(); }
  if (!map) { map = L.map('map', { zoomControl: true }).setView([39.5, -98.35], 4);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map); layer = L.layerGroup().addTo(map); }
  layer.clearLayers();
  const pin = (p, txt, cls, tip) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="pin ' + cls + '" style="width:26px;height:26px">' + txt + '</div>', iconSize: [26, 26], iconAnchor: [13, 13] }) }).bindTooltip(tip).addTo(layer);
  const pts = []; let n = 0;
  if (S.route) { pts.push(S.route.start); pin(S.route.start, 'S', 's', 'Start'); }
  for (const s of S.stops) if (inTrip(s)) { n++; pts.push(s); pin(s, n, (s.kind === 'extra' ? 'x' : '') + (s.rt > 0 ? ' r' + ((s.rt - 1) % 6 + 1) : ''), s.label || s.addr); }
    else if (s.status === 'ok') L.circleMarker([s.lat, s.lon], { radius: 5, color: '#7b8a84', weight: 2, fillOpacity: .5 }).bindTooltip(s.label || s.addr).addTo(layer);
  if (S.route && S.route.end) { pts.push(S.route.end); pin(S.route.end, 'F', 's', 'Finish'); }
  if (S.route) L.polyline(geom || pts.map(p => [p.lat, p.lon]), { color: '#0b6e4f', weight: 4, opacity: .8, dashArray: geom ? null : '6 8' }).addTo(layer);
  if (pts.length) map.fitBounds(L.latLngBounds(pts.map(p => [p.lat, p.lon])).pad(0.15), { maxZoom: 15, animate: false });
}

/* ---------- dialogs ---------- */
let dKind = 'insp', dPin = 'any';
let fromMiss = null;
function openStop(s, preset, miss) {
  fromMiss = miss || null; const im = $('#f_img'); im.hidden = !(miss && miss.img); im.classList.remove('big'); if (miss && miss.img) im.src = miss.img;
  editing = s || null; dKind = s ? s.kind : (preset || 'insp'); dPin = s ? s.pin : 'any';
  $('#stopdlgtitle').textContent = s ? 'Edit stop' : 'Add a stop';
  $('#f_addr').value = s ? s.addr : ''; $('#f_label').value = s ? s.label : ''; $('#f_mins').value = s ? s.mins : S.mins;
  setSeg('#f_kind', dKind); setSeg('#f_pin', dPin); $('#f_del').hidden = !s;
  const alts = $('#f_alts'); alts.textContent = '';
  if (s && s.alts && s.alts.length) { alts.append(el('p', { class: 'hint', style: 'width:100%;margin:0' }, 'Also on that page:'));
    for (const a of s.alts) { const b = el('button', { type: 'button' }, a); b.onclick = () => { $('#f_addr').value = a; }; alts.append(b); } }
  $('#stopdlg').showModal();
}
$('#f_kind').onclick = e => { const v = e.target.dataset.v; if (!v) return; dKind = v; setSeg('#f_kind', v); if (!editing) $('#f_mins').value = v === 'extra' ? 15 : S.mins; };
$('#f_pin').onclick = e => { const v = e.target.dataset.v; if (v) { dPin = v; setSeg('#f_pin', v); } };
$('#f_cancel').onclick = () => $('#stopdlg').close();
$('#f_img').onclick = e => e.target.classList.toggle('big');
$('#f_del').onclick = () => { S.stops = S.stops.filter(x => x !== editing); $('#stopdlg').close(); changed(); say('Stop deleted.'); };
$('#stopform').onsubmit = e => {
  e.preventDefault();
  const addr = Core.clean($('#f_addr').value); if (!addr) return;
  const o = { label: $('#f_label').value.trim(), kind: dKind, pin: dPin, mins: Math.max(0, +$('#f_mins').value || 0) };
  if (editing) { const moved = Core.key(addr) !== Core.key(editing.addr); Object.assign(editing, o, { addr }); if (moved || editing.status === 'fail') { editing.status = 'pending'; delete editing.lat; delete editing.lon; } }
  else { const s = addStop(addr, o); if (s) { Object.assign(s, o); if (fromMiss) { s.src = fromMiss.name; MISS = MISS.filter(x => x !== fromMiss); saveMiss(); } } else say('That is your home address: choose Home under Finish at.', true); }
  $('#stopdlg').close(); changed(); locateAll();
};
function openSettings() { $('#s_home').value = S.home; $('#s_area').value = S.area; $('#s_maps').value = S.maps; $('#s_mins').value = S.mins; $('#setdlg').showModal(); }
$('#setbtn').onclick = openSettings; $('#s_cancel').onclick = () => $('#setdlg').close();
$('#setform').onsubmit = e => { e.preventDefault(); const home = Core.clean($('#s_home').value), moved = home !== S.home || $('#s_area').value.trim() !== S.area;
  S.home = home; S.area = $('#s_area').value.trim(); S.maps = $('#s_maps').value; S.mins = Math.max(0, +$('#s_mins').value || 0); $('#setdlg').close();
  if (moved) { for (const s of S.stops) if (s.status === 'fail') s.status = 'pending'; changed(); locateAll(); } else { save(); render(); } };
function confirmBox(text, yes) { $('#confirmtext').textContent = text; $('#confirmyes').textContent = yes; const d = $('#confirmdlg'); d.returnValue = 'no'; d.showModal(); return new Promise(r => d.addEventListener('close', () => r(d.returnValue === 'yes'), { once: true })); }
$('#clearbtn').onclick = async () => { if (await confirmBox('Remove all ' + S.stops.length + ' stops?', 'Remove all')) { S.stops = []; changed(); say('List cleared.'); } };

/* ---------- suggest routes ---------- */
function sugCount() { const n = S.stops.filter(s => s.status === 'ok' && s.rt !== -1).length, per = Math.max(1, Math.min(n, +$('#g_per').value || 1)), k = Math.ceil(n / per);
  $('#g_hint').textContent = n + ' stops make ' + k + ' route' + (k > 1 ? 's' : '') + ' of up to ' + per + ', grouped by area.'; return per; }
function openSuggest() { const n = S.stops.filter(s => s.status === 'ok' && s.rt !== -1).length; $('#g_per').value = Math.ceil(n / 2); $('#g_per').max = n; sugCount(); $('#sugdlg').showModal(); }
$('#g_per').oninput = sugCount; $('#g_cancel').onclick = () => $('#sugdlg').close();
$('#g_clear').onclick = () => { for (const s of S.stops) s.rt = 0; S.routes = []; $('#sugdlg').close(); changed(); say('All stops are back to No route.'); };
$('#sugform').onsubmit = e => { e.preventDefault();
  const ok = S.stops.filter(s => s.status === 'ok' && s.rt !== -1), r = Core.splitRoutes(ok, sugCount()); ok.forEach((s, i) => { s.rt = r[i]; });
  S.cities = []; S.routes = []; $('#sugdlg').close(); changed();
  const k = Math.max(...r); say(k + ' route' + (k > 1 ? 's' : '') + ' suggested. Tap a route, then Plan best route.'); };

/* ---------- trip done, past trips ---------- */
$('#donebtn').onclick = async () => {
  const trip = S.stops.filter(inTrip); if (!S.route || !trip.length || !lastTot) return;
  const miles = +(lastTot.dist / 1609.344).toFixed(1);
  if (!(await confirmBox('Mark this trip done? Its ' + trip.length + ' stop' + (trip.length > 1 ? 's come' : ' comes') + ' off the list and the trip is saved under Past trips.', 'Trip done'))) return;
  S.log.unshift({ t: Date.now(), n: trip.length, mi: miles, min: Math.round(lastTot.drive / 60), cities: [...new Set(trip.map(s => s.city).filter(Boolean))], routes: S.routes.slice().sort(), addrs: trip.map(s => (s.label ? s.label + ': ' : '') + s.addr) });
  S.stops = S.stops.filter(s => !inTrip(s)); for (const s of S.stops) if (s.rt === -1) s.rt = 0; // skipped stops are back on for the next trip
  S.cities = []; S.routes = []; changed();
  say('Trip saved: ' + trip.length + ' stop' + (trip.length > 1 ? 's' : '') + ', ' + miles.toFixed(1) + ' miles.');
};
function drawLog() {
  const box = $('#loglist'); box.textContent = ''; let tot = 0;
  for (const e of S.log) { tot += e.mi;
    const d = new Date(e.t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    const x = el('button', { type: 'button', class: 'btn danger', title: 'Remove this trip' }, 'Remove'); x.onclick = () => { S.log = S.log.filter(o => o !== e); save(); drawLog(); render(); };
    const det = el('details', {}, el('summary', {}, e.n + ' stop' + (e.n > 1 ? 's' : '') + ' · ' + e.mi.toFixed(1) + ' miles · ' + Core.fmtDur(e.min * 60)));
    for (const a of e.addrs || []) det.append(el('div', { class: 'addr' }, a));
    box.append(el('div', { class: 'logrow' }, el('div', { class: 'body' }, el('div', { class: 'name' }, d + (e.routes && e.routes.length ? ' · Route ' + e.routes.join(' + ') : '') + (e.cities && e.cities.length ? ' · ' + e.cities.join(', ') : '')), det), x));
  }
  $('#logtotal').textContent = S.log.length ? S.log.length + ' trip' + (S.log.length > 1 ? 's' : '') + ' · ' + tot.toFixed(1) + ' miles in all' : 'No past trips yet.';
}
$('#logbtn').onclick = () => { drawLog(); $('#logdlg').showModal(); };

/* ---------- send to phone ---------- */
const b64 = { enc: s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), dec: s => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))) };
function shareURL() {
  const p = { v: 1, st: S.start, en: S.end, h: S.home, d: S.depart, r: S.route, s: S.stops.filter(inTrip).map(s => [s.addr, s.label, +s.lat.toFixed(5), +s.lon.toFixed(5), s.kind === 'extra' ? 1 : 0, s.pin, s.mins, s.done ? 1 : 0]) };
  return location.href.split('#')[0] + '#p=' + b64.enc(JSON.stringify(p));
}
$('#sharebtn').onclick = async () => {
  if (!S.stops.some(inTrip)) { say('Add a stop first, then send the route.', true); return; }
  const url = shareURL(), q = $('#qr'); $('#sharelink').value = url; q.textContent = ''; q.hidden = false;
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname) || location.protocol === 'file:';
  $('#sharehint').textContent = local ? 'This copy is running only on this computer, so a phone cannot open the link yet. It works once the app is on a web address.' : 'Point the phone camera at the code. The route opens with every stop and its navigate button.';
  try { if (!self.qrcode) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js');
    const g = qrcode(0, 'L'); g.addData(url); g.make(); q.innerHTML = g.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
  catch (e) { q.hidden = true; if (!local) $('#sharehint').textContent = 'Too many stops for a code. Copy the link and text or email it to the phone.'; }
  $('#sharedlg').showModal();
};
$('#copybtn').onclick = async () => { try { await navigator.clipboard.writeText($('#sharelink').value); $('#copybtn').textContent = 'Copied'; } catch (e) { $('#sharelink').select(); } setTimeout(() => { $('#copybtn').textContent = 'Copy link'; }, 1500); };
async function loadShared() {
  const m = /^#p=(.+)/.exec(location.hash); if (!m) return;
  let p; try { p = JSON.parse(b64.dec(m[1])); } catch (e) { say('That route link is damaged.', true); return; }
  history.replaceState(null, '', location.pathname + location.search);
  if (S.stops.length && !(await confirmBox('Open the route that was sent? It replaces the ' + S.stops.length + ' stops on this device.', 'Open it'))) return;
  S.start = p.st; S.end = p.en; S.depart = p.d || ''; if (p.h && !S.home) S.home = p.h; S.route = p.r || null;
  S.stops = p.s.map(a => ({ id: uid(), addr: a[0], label: a[1], lat: a[2], lon: a[3], kind: a[4] ? 'extra' : 'insp', pin: a[5], mins: a[6], done: !!a[7], status: 'ok', src: '', alts: [], city: cityFromAddr(a[0]), rt: 0 })); S.cities = []; S.routes = [];
  save(); render(); say('Route loaded: ' + S.stops.length + ' stops.');
}

/* ---------- wiring ---------- */
addEventListener('error', e => say('Something went wrong: ' + (e.message || 'unknown error'), true));
addEventListener('unhandledrejection', e => say('Something went wrong: ' + ((e.reason && e.reason.message) || e.reason || 'unknown error'), true));
$('#startseg').onclick = e => { const v = e.target.dataset.v; if (!v) return; S.start.mode = v; changed(); if (v === 'home' && !S.home) $('#homeaddr').focus(); if (v === 'addr') $('#startaddr').focus(); };
$('#endseg').onclick = e => { const v = e.target.dataset.v; if (!v) return; S.end.mode = v; changed(); if (v === 'home' && !S.home) $('#homeaddr').focus(); if (v === 'addr') $('#endaddr').focus(); };
$('#startaddr').onchange = e => { S.start.addr = e.target.value.trim(); changed(); };
$('#endaddr').onchange = e => { S.end.addr = e.target.value.trim(); changed(); };
$('#homeaddr').onchange = e => { S.home = Core.clean(e.target.value); changed(); say(S.home ? 'Home address saved.' : ''); };
$('#depart').onchange = e => { S.depart = e.target.value; save(); render(); };
$('#typebtn').onclick = () => openStop(null);
for (const id of ['#cam', '#files']) $(id).onchange = e => { const f = [...e.target.files]; e.target.value = ''; importFiles(f); };
$('#planbtn').onclick = () => plan(true);
const sec = $('#stopsec');
addEventListener('dragover', e => { e.preventDefault(); sec.classList.add('drop'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) sec.classList.remove('drop'); });
addEventListener('drop', e => { e.preventDefault(); sec.classList.remove('drop'); if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files); });
addEventListener('paste', e => { if (e.clipboardData.files.length && !document.querySelector('dialog[open]')) importFiles(e.clipboardData.files); });
for (const s of S.stops) if (s.status === 'ok' && !s.city) s.city = cityFromAddr(s.addr);
render(); loadShared().then(locateAll);
