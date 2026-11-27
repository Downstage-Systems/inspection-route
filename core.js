// Pure logic: finding addresses in page text, ordering stops, formatting. No DOM, so node can test it.
(function (root) {
  const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
  const SUF = 'Street|St|Avenue|Ave|Av|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Court|Ct|Way|Place|Pl|Circle|Cir|Parkway|Pkwy|Terrace|Ter|Trail|Trl|Highway|Hwy|Loop|Run|Path|Point|Pt|Square|Sq|Crescent|Cres|Alley|Aly|Row|Pike|Ridge|Crossing|Xing|Close|Broadway';
  const DIR = '(?:NE|NW|SE|SW|N|S|E|W|North|South|East|West)\\.?';
  const UNIT = '(?:[,\\s]+(?:Apt|Apartment|Unit|Ste|Suite|Bldg|Lot|#)\\.?\\s*#?\\s*[A-Za-z0-9-]+)?';
  const NUM = '\\b\\d{1,6}[A-Za-z]?'; // no look-behind: older iPhones cannot parse it
  const STREET = NUM + '\\s+(?:[A-Za-z0-9.\'-]+\\s+){0,4}?(?:' + SUF + ')\\b\\.?(?:\\s+' + DIR + '(?=[\\s,]|$))?' + UNIT;
  const CITYZIP = '[,\\s]+([A-Za-z][A-Za-z .\'-]{1,28}?)[,\\s]+([A-Za-z]{2})\\.?[,\\s]+(\\d{5})(?:-\\d{4})?(?!\\d)';
  const RE_FULL = new RegExp(STREET + '(?:' + CITYZIP + ')?', 'gi');
  const RE_STREET = new RegExp('^' + STREET, 'i');
  // Streets with no usual ending ("1234 County Road 12", "5 Via Verde") still count when city, state and ZIP follow.
  const RE_LOOSE = new RegExp(NUM + '\\s+[A-Za-z][A-Za-z0-9 .\'#-]{2,40}?' + CITYZIP, 'gi');
  const GOOD = /(property|site|subject|inspection|location|service|job|premises|situs|project)\s*(address|location|:)?\s*[:#-]?\s*$/i;
  const POOR = /(mail|mailing|billing|bill to|remit|office|owner|return|from|company|sender|branch|headquarter)[\w\s]{0,14}(address)?\s*[:#-]?\s*$/i;

  function clean(a) {
    return a.replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/^[\s,]+|[\s,.]+$/g, '').trim();
  }
  const key = a => a.toLowerCase().replace(/[^a-z0-9]/g, '');

  // Returns [{addr, score}] best first. Score 3+: street, city, state, ZIP. 1: street only.
  function findAddresses(text) {
    const t = String(text || '').replace(/[|_]/g, ' ').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ', ');
    const out = new Map();
    const take = (m, base) => {
      if (m.index && /[\w#-]/.test(t[m.index - 1])) return; // part of a longer number or code
      let addr = m[0], score = base;
      const st = m[2] && m[2].toUpperCase();
      if (m[3]) {
        if (STATES.has(st)) score = 3;
        else { if (base === 2) return; const s = RE_STREET.exec(addr); if (!s) return; addr = s[0]; score = 1; }
      } else if (base === 2) return;
      const before = t.slice(Math.max(0, m.index - 60), m.index);
      if (GOOD.test(before)) score += 2;
      if (POOR.test(before)) score -= 1.5;
      if (/\bP\.?\s?O\.?\s*Box\b/i.test(addr)) return;
      addr = clean(addr).replace(/\b([a-z]{2})(\.?,?\s+\d{5}(?:-\d{4})?)$/i, (_, s, z) => s.toUpperCase() + z.replace('.', ''));
      const k = key(addr);
      if (addr.length < 8) return;
      for (const [ok, ov] of out) { // keep the fuller of two overlapping finds
        if (ok.includes(k)) { ov.score = Math.max(ov.score, score); return; }
        if (k.includes(ok)) { score = Math.max(score, ov.score); out.delete(ok); }
      }
      out.set(k, { addr, score: score - m.index / 1e6 });
    };
    let m;
    // Forms that print the parts as separate fields: "Address: 3225 Arlington Cir / City: Davenport  State: IA  ZIP: 52803".
    // A rough scan can garble the labels ("Cay:" for "City:", "1A" for "IA"), so lean on the layout:
    // street after "Address:", then <label>: city, State: xx, ZIP: 12345 on the next line.
    const reA = /\bAddress\s*[:;.]?\s*(\d[^,]{3,60}?)\s*(?=,|$|\s+C\w{1,3}y\s*[:;])/gi;
    while ((m = reA.exec(t))) {
      const tail = t.slice(m.index + m[0].length, m.index + m[0].length + 240);
      const st = /\bSt\w{1,3}e\s*[:;.|]*\s*([A-Za-z1|]{2})\b/i.exec(tail);
      let city = /^[,\s]*(?:\S{1,3}\s+)?\w{2,5}\s*[:;]\s*([A-Za-z][A-Za-z .'-]{1,28}?)\s*[|,.]?\s*(?=,|\s+(?:St\w{1,4}|Z\wP|C\w{3,6}y)\s*[:;.|]|$)/i.exec(tail);
      if (!city && st) { // whatever sits just before "State:" on that line is the city, however its label was read
        let seg = tail.slice(0, st.index); seg = seg.slice(seg.lastIndexOf(',') + 1);
        const lab = /^.*?[:;]\s*/.exec(seg); seg = (lab ? seg.slice(lab[0].length) : seg.trim().replace(/^\S+\s+/, '')).replace(/[^A-Za-z]+$/, '').trim();
        if (/^[A-Za-z][A-Za-z .'-]{1,28}$/.test(seg)) city = [0, seg];
      }
      let zip = /\bZ[I1l|]P(?:\s*Code)?\s*[:;.]?\s*(\d{5})(?!\d)/i.exec(tail);
      if (!city && !st && !zip) continue; // not a labelled form: the ordinary "street, city, ST zip" search handles it
      if (!zip) zip = /(?:^|[^\d])(\d{5})(?!\d)/.exec(tail.slice(0, 120));
      if (!city && !zip) continue;
      let S2 = st ? st[1].toUpperCase() : '';
      if (!STATES.has(S2)) { const fix = S2.replace(/[1L|J]/g, 'I'); S2 = STATES.has(fix) && zip ? fix : ''; }
      const tidy = RE_STREET.exec(m[1].trim()); // drop stray marks the scan picked up after the street name
      const addr = clean([(tidy ? tidy[0] : m[1].replace(/[^A-Za-z0-9]+$/, '')), city ? city[1] : '', [S2, zip ? zip[1] : ''].filter(Boolean).join(' ')].filter(Boolean).join(', '));
      out.set(key(addr), { addr, score: 6 - m.index / 1e6 });
    }
    RE_FULL.lastIndex = 0; while ((m = RE_FULL.exec(t))) take(m, 1);
    RE_LOOSE.lastIndex = 0; while ((m = RE_LOOSE.exec(t))) take(m, 2);
    return [...out.values()].sort((a, b) => b.score - a.score);
  }

  // Best order for `nodes`, leaving `from`, optionally arriving at `to`. D is a cost matrix (may be one-way different).
  function optPath(D, from, nodes, to) {
    const m = nodes.length;
    if (m < 2) return nodes.slice();
    const tail = j => (to == null ? 0 : D[nodes[j]][to]);
    if (m <= 13) { // exact
      const N = 1 << m, dp = new Float64Array(N * m).fill(Infinity), par = new Int8Array(N * m).fill(-1);
      for (let j = 0; j < m; j++) dp[(1 << j) * m + j] = D[from][nodes[j]];
      for (let mask = 1; mask < N; mask++) for (let j = 0; j < m; j++) {
        const cur = dp[mask * m + j];
        if (!(mask >> j & 1) || cur === Infinity) continue;
        for (let k = 0; k < m; k++) {
          if (mask >> k & 1) continue;
          const nm = mask | 1 << k, v = cur + D[nodes[j]][nodes[k]];
          if (v < dp[nm * m + k]) { dp[nm * m + k] = v; par[nm * m + k] = j; }
        }
      }
      let best = Infinity, bj = 0;
      for (let j = 0; j < m; j++) { const v = dp[(N - 1) * m + j] + tail(j); if (v < best) { best = v; bj = j; } }
      const ord = []; let mask = N - 1, j = bj;
      while (j >= 0) { ord.push(nodes[j]); const p = par[mask * m + j]; mask ^= 1 << j; j = p; }
      return ord.reverse();
    }
    // Larger days: nearest neighbour, then keep any swap, reversal or move that shortens the trip.
    const cost = o => { let c = D[from][o[0]]; for (let i = 1; i < o.length; i++) c += D[o[i - 1]][o[i]]; return c + (to == null ? 0 : D[o[o.length - 1]][to]); };
    let ord = [], left = nodes.slice(), cur = from;
    while (left.length) { let bi = 0; for (let i = 1; i < left.length; i++) if (D[cur][left[i]] < D[cur][left[bi]]) bi = i; cur = left[bi]; ord.push(cur); left.splice(bi, 1); }
    let best = cost(ord), improved = true, guard = 0;
    while (improved && guard++ < 60) {
      improved = false;
      for (let i = 0; i < m - 1; i++) for (let j = i + 1; j < m; j++) {
        const c = ord.slice(0, i).concat(ord.slice(i, j + 1).reverse(), ord.slice(j + 1)), v = cost(c);
        if (v < best - 1e-9) { ord = c; best = v; improved = true; }
      }
      for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
        if (i === j) continue;
        const c = ord.slice(); const [x] = c.splice(i, 1); c.splice(j, 0, x); const v = cost(c);
        if (v < best - 1e-9) { ord = c; best = v; improved = true; }
      }
    }
    return ord;
  }

  // pins: per stop 'any' | 'first' | 'last'. Stops are matrix indexes 1..n, start is 0, endIdx or null.
  function orderStops(D, pins, endIdx) {
    const idx = pins.map((_, i) => i + 1);
    const firsts = idx.filter(i => pins[i - 1] === 'first'), lasts = idx.filter(i => pins[i - 1] === 'last'), mids = idx.filter(i => pins[i - 1] !== 'first' && pins[i - 1] !== 'last');
    const from = firsts.length ? firsts[firsts.length - 1] : 0, to = lasts.length ? lasts[0] : endIdx;
    return firsts.concat(optPath(D, from, mids, to), lasts);
  }

  function haversine(a, b) {
    const R = 6371000, r = x => x * Math.PI / 180, dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // Split stops into routes of at most `per` stops each, keeping neighbours together. Returns a route number per stop.
  function splitRoutes(pts, per) {
    const n = pts.length; per = Math.max(1, Math.min(per | 0, n));
    const k = Math.ceil(n / per); if (k <= 1) return pts.map(() => 1);
    const lat0 = pts.reduce((a, p) => a + p.lat, 0) / n * Math.PI / 180;
    const X = pts.map(p => [p.lon * Math.cos(lat0) * 111.3, p.lat * 110.6]);
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
    const mean = [X.reduce((a, x) => a + x[0], 0) / n, X.reduce((a, x) => a + x[1], 0) / n];
    let cents = [X.reduce((b, x) => d2(x, mean) > d2(b, mean) ? x : b, X[0])];
    while (cents.length < k) cents.push(X.reduce((b, x) => Math.min(...cents.map(c => d2(x, c))) > Math.min(...cents.map(c => d2(b, c))) ? x : b, X[0]));
    let asg = [];
    for (let it = 0; it < 15; it++) {
      const cnt = new Array(k).fill(0); asg = new Array(n).fill(-1);
      const pref = X.map(x => cents.map((c, j) => [d2(x, c), j]).sort((a, b) => a[0] - b[0]));
      const order = X.map((_, i) => i).sort((a, b) => (pref[b][1][0] - pref[b][0][0]) - (pref[a][1][0] - pref[a][0][0])); // most to lose goes first
      for (const i of order) for (const [, j] of pref[i]) if (cnt[j] < per) { asg[i] = j; cnt[j]++; break; }
      cents = cents.map((c, j) => { const m = X.filter((_, i) => asg[i] === j); return m.length ? [m.reduce((a, x) => a + x[0], 0) / m.length, m.reduce((a, x) => a + x[1], 0) / m.length] : c; });
    }
    const used = [...new Set(asg)].sort((a, b) => a - b);
    return asg.map(a => used.indexOf(a) + 1);
  }
  const fmtDur = s => { const m = Math.round(s / 60); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
  const fmtDist = m => { const mi = m / 1609.344; return (mi < 10 ? mi.toFixed(1) : Math.round(mi)) + ' mi'; };

  const api = { splitRoutes, findAddresses, optPath, orderStops, haversine, fmtDur, fmtDist, key, clean };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
