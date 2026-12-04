'use strict';
/* 실거래 지도: 국토부 실거래가를 단지별로 묶어 지도와 목록에 보여 준다. */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPE_LABEL = { apt: '아파트', offi: '오피스텔', rh: '연립·다세대' };
const AREA_COLORS = ['#c2410c', '#1f5f8b', '#2f7d4f', '#6b4fa0', '#8a5a00'];

/** 만원 → '12억 3,000' */
function won(p) {
  const eok = Math.floor(p / 10000), man = p % 10000;
  if (!eok) return `${man.toLocaleString('ko-KR')}만`;
  return man ? `${eok}억 ${man.toLocaleString('ko-KR')}` : `${eok}억`;
}
/** 만원 → '9.8억' (마커용 짧은 표기) */
function short(p) {
  if (p < 10000) return `${Math.round(p / 100) / 10}천`.replace('.0천', '천');
  return `${(p / 10000).toFixed(p >= 100000 ? 0 : 1).replace(/\.0$/, '')}억`;
}
const pyeong = (a) => Math.round(a / 3.3058);
const areaLabel = (a) => (a == null ? '-' : `${a.toFixed(1).replace(/\.0$/, '')}㎡(${pyeong(a)}평)`);

/* ---------- 상태 ---------- */
const S = {
  cfg: {}, regions: [], gen: 0,
  loaded: new Map(),      // 지역코드 → 'loading' | 'done' | 'error'
  trades: new Map(),      // id → 거래
  geo: new Map(),         // complexKey → { lat, lng, precision }
  complexes: new Map(),   // complexKey → 단지
  selected: null,
  filters: { types: ['apt'], min: 47000, max: 120000, area: 'all', age: 'all', months: 3, q: '' },
  sort: 'recent',
};

/* ---------- URL ↔ 필터 ---------- */
function readUrl() {
  const q = new URLSearchParams(location.search);
  const f = S.filters;
  if (q.get('types')) f.types = q.get('types').split(',').filter((t) => TYPE_LABEL[t]);
  if (!f.types.length) f.types = ['apt'];
  const pr = (q.get('price') || '').split('-').map(Number);
  if (pr.length === 2 && pr.every((n) => Number.isFinite(n))) [f.min, f.max] = pr;
  if (q.get('area')) f.area = q.get('area');
  if (q.get('age')) f.age = q.get('age');
  if (q.get('q')) f.q = q.get('q');
  if (q.get('months')) f.months = Number(q.get('months')) || 3;
  if (q.get('sort')) S.sort = q.get('sort');
  const c = (q.get('center') || '').split(',').map(Number);
  return { center: c.length === 2 && c.every(Number.isFinite) ? c : [37.5045, 127.0490], zoom: Number(q.get('zoom')) || 14 };
}
function writeUrl() {
  const f = S.filters, c = map.getCenter();
  const q = new URLSearchParams({ types: f.types.join(','), price: `${f.min}-${f.max}`, area: f.area, age: f.age, months: f.months, sort: S.sort, center: `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`, zoom: map.getZoom() });
  if (f.q) q.set('q', f.q);
  history.replaceState(null, '', `?${q}`);
}

/* ---------- 지도 ---------- */
const init = readUrl();
const map = L.map('map', { zoomControl: true, minZoom: 10, maxZoom: 18 }).setView(init.center, init.zoom);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · 실거래 자료: 국토교통부',
}).addTo(map);
const cluster = L.markerClusterGroup({
  maxClusterRadius: 48, showCoverageOnHover: false, spiderfyOnMaxZoom: true, disableClusteringAtZoom: 17,
  iconCreateFunction(c) {
    const ps = c.getAllChildMarkers().map((m) => m.options.price);
    const lo = Math.min(...ps), hi = Math.max(...ps);
    return L.divIcon({ html: `<div class="cluster" style="width:64px;height:64px"><div><b>${ps.length}</b>${lo === hi ? short(lo) : `${short(lo)}~${short(hi)}`}</div></div>`, className: '', iconSize: [64, 64] });
  },
});
map.addLayer(cluster);
const guLayer = L.layerGroup().addTo(map);
const markers = new Map(); // complexKey → marker
const hint = L.DomUtil.create('div', 'zoom-hint', map.getContainer());
hint.hidden = true;

/* ---------- 데이터 불러오기 ---------- */
function visibleRegions() {
  if (map.getZoom() < 12) return [];
  const b = map.getBounds().pad(0.35);
  const c = map.getCenter();
  const inView = S.regions.filter((r) => b.contains([r.lat, r.lng]));
  const nearest = [...S.regions].sort((a, b2) => c.distanceTo([a.lat, a.lng]) - c.distanceTo([b2.lat, b2.lng]))[0];
  return [...new Set([nearest, ...inView])].slice(0, 6);
}

async function ensureVisible() {
  hint.hidden = map.getZoom() >= 12;
  hint.textContent = '지도를 더 확대하면 실거래가를 불러와요';
  for (const r of visibleRegions()) if (!S.loaded.has(r.code)) await loadRegion(r);
}

async function loadRegion(r) {
  const gen = S.gen;
  S.loaded.set(r.code, 'loading');
  setStatus();
  try {
    const q = new URLSearchParams({ lawd: r.code, months: S.filters.months, types: S.filters.types.join(',') });
    const res = await fetch(`/api/trades?${q}`);
    const body = await res.json();
    if (gen !== S.gen) return;
    if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { setup: body.setup });
    for (const t of body.items) {
      S.trades.set(t.id, t);
      if (t.lat != null && !S.geo.has(t.complexKey)) S.geo.set(t.complexKey, { lat: t.lat, lng: t.lng, precision: t.precision });
    }
    if (body.errors?.length) showNotice(`일부 자료를 받지 못했어요: ${body.errors.slice(0, 3).map(esc).join(' / ')}${body.errors.length > 3 ? ' …' : ''}`);
    S.loaded.set(r.code, 'done');
    rebuild();
    await geocodeMissing(gen);
  } catch (e) {
    if (gen !== S.gen) return;
    S.loaded.set(r.code, 'error');
    if (e.setup) showSetup(); else showNotice(`${esc(r.name)} 자료를 불러오지 못했어요: ${esc(e.message)}`);
  }
  setStatus();
}

async function geocodeMissing(gen) {
  const need = new Map();
  for (const t of S.trades.values()) if (!S.geo.has(t.complexKey) && !need.has(t.complexKey)) need.set(t.complexKey, { key: t.complexKey, gu: t.gu, dong: t.dong, jibun: t.jibun });
  const list = [...need.values()];
  for (let i = 0; i < list.length; i += 60) {
    setStatus(`단지 위치 찾는 중… ${i}/${list.length}`);
    const res = await fetch('/api/geocode', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ places: list.slice(i, i + 60) }) });
    if (!res.ok || gen !== S.gen) return;
    const { results } = await res.json();
    for (const [k, v] of Object.entries(results)) if (v) S.geo.set(k, v);
    rebuild();
  }
  setStatus();
}

function resetData() {
  S.gen++;
  S.loaded.clear(); S.trades.clear(); S.complexes.clear();
  S.selected = null;
  showList();
  rebuild();
  ensureVisible();
}

/* ---------- 단지 묶기 + 필터 ---------- */
function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
function position(key) {
  const g = S.geo.get(key);
  if (!g) return null;
  if (g.precision === 'parcel' || g.precision === 'demo') return [g.lat, g.lng];
  // 동·구 단위 위치는 같은 점에 겹치지 않도록 단지마다 고정된 작은 오프셋을 준다(대략 위치).
  const h = hash(key), ang = (h % 360) * Math.PI / 180, rad = (g.precision === 'gu' ? 0.012 : 0.0035) * (0.3 + ((h >>> 9) % 70) / 100);
  return [g.lat + Math.sin(ang) * rad, g.lng + Math.cos(ang) * rad * 1.25];
}
function areaOk(a) {
  if (S.filters.area === 'all') return true;
  const [lo, hi] = S.filters.area.split('-').map(Number);
  return a != null && a > lo && a <= hi;
}
function ageOk(built) {
  if (S.filters.age === 'all') return true;
  if (!built) return false;
  const [lo, hi] = S.filters.age.split('-').map(Number), age = new Date().getFullYear() - built;
  return age >= lo && age <= hi;
}
const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
function nameOk(c) {
  const q = norm(S.filters.q);
  return !q || norm(c.name).includes(q) || norm(c.dong).includes(q) || norm(c.gu).includes(q);
}
/** 평당가(만원) */
const perPy = (t) => (t.area ? Math.round(t.price / (t.area / 3.3058)) : null);
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const tradeOk = (t) => t.price >= S.filters.min && t.price <= S.filters.max && areaOk(t.area) && S.filters.types.includes(t.type);

function rebuild() {
  const groups = new Map();
  for (const t of S.trades.values()) {
    let c = groups.get(t.complexKey);
    if (!c) groups.set(t.complexKey, (c = { key: t.complexKey, name: t.name, type: t.type, gu: t.gu, dong: t.dong, jibun: t.jibun, built: t.built, all: [] }));
    c.all.push(t);
  }
  S.complexes.clear();
  for (const c of groups.values()) {
    c.all.sort((a, b) => b.date.localeCompare(a.date) || b.price - a.price);
    c.hits = c.all.filter(tradeOk);
    c.pos = position(c.key);
    c.precision = S.geo.get(c.key)?.precision;
    if (c.hits.length && ageOk(c.built) && nameOk(c)) S.complexes.set(c.key, c);
  }
  drawMarkers();
  drawGu();
  drawList();
  if (S.selected) S.complexes.has(S.selected) ? showDetail(S.selected, false) : showList();
}

function drawMarkers() {
  cluster.clearLayers();
  markers.clear();
  const layers = [];
  for (const c of S.complexes.values()) {
    if (!c.pos) continue;
    const latest = c.hits[0];
    const m = L.marker(c.pos, {
      price: latest.price,
      keyboard: true,
      title: `${c.name} ${won(latest.price)}`,
      icon: L.divIcon({ className: '', iconSize: null, html: `<div class="bubble ${c.type}${S.selected === c.key ? ' on' : ''}"><div class="b">${short(latest.price)}<small>${latest.area ? `${pyeong(latest.area)}평` : ''}${c.hits.length > 1 ? ` · ${c.hits.length}건` : ''}</small></div></div>` }),
    });
    m.on('click', () => showDetail(c.key, true));
    markers.set(c.key, m);
    layers.push(m);
  }
  cluster.addLayers(layers);
}

/* 줌 12 미만: 구별 요약(조건에 맞는 거래의 평당가 중앙값). 아직 안 불러온 구는 이름만 */
function drawGu() {
  guLayer.clearLayers();
  const low = map.getZoom() < 12;
  low ? map.removeLayer(cluster) : map.addLayer(cluster);
  if (!low) return;
  const byGu = new Map();
  for (const c of S.complexes.values()) for (const t of c.hits) {
    const v = perPy(t); if (v == null) continue;
    (byGu.get(t.lawd) ?? byGu.set(t.lawd, { per: [], n: 0 }).get(t.lawd)).per.push(v);
    byGu.get(t.lawd).n++;
  }
  for (const r of S.regions) {
    const g = byGu.get(r.code);
    const body = g ? `<em>평당 ${won(median(g.per))}</em><br>${g.n}건` : '';
    const title = g ? `${r.name}: 조건 맞는 거래 ${g.n}건` : S.loaded.get(r.code) === 'done' ? `${r.name}: 조건 맞는 거래 없음` : `${r.name}: 확대하면 불러와요`;
    const m = L.marker([r.lat, r.lng], { keyboard: true, title, zIndexOffset: g ? 1000 : 0, icon: L.divIcon({ className: '', iconSize: null, html: `<div class="gu${g ? '' : ' idle'}"><b>${esc(r.name)}</b>${body}</div>` }) });
    m.on('click', () => map.setView([r.lat, r.lng], 14));
    guLayer.addLayer(m);
  }
}

function drawList() {
  const b = map.getBounds();
  let rows = [...S.complexes.values()].filter((c) => c.pos && b.contains(c.pos));
  const by = { recent: (a, b2) => b2.hits[0].date.localeCompare(a.hits[0].date), low: (a, b2) => a.hits[0].price - b2.hits[0].price, high: (a, b2) => b2.hits[0].price - a.hits[0].price, many: (a, b2) => b2.hits.length - a.hits.length };
  rows.sort(by[S.sort] ?? by.recent);
  $('#count').textContent = rows.length.toLocaleString('ko-KR');
  const shown = rows.slice(0, 200);
  $('#list').innerHTML = shown.map((c) => {
    const t = c.hits[0];
    return `<li><button type="button" data-key="${esc(c.key)}" class="${S.selected === c.key ? 'on' : ''}">
      <span class="name">${esc(c.name)}<span class="tag">${TYPE_LABEL[c.type]}</span>${c.precision && c.precision !== 'parcel' && c.precision !== 'demo' ? '<span class="tag approx">위치 대략</span>' : ''}</span>
      <span class="p">${won(t.price)}</span>
      <span class="where">${esc(c.gu)} ${esc(c.dong)} ${esc(c.jibun)}${c.built ? ` · ${c.built}년` : ''}</span>
      <span class="sub r">${areaLabel(t.area)} · ${t.floor ?? '-'}층</span>
      <span class="sub">거래 ${c.hits.length}건${perPy(t) ? ` · 평당 ${won(perPy(t))}` : ''}</span>
      <span class="sub r">${t.date}</span></button></li>`;
  }).join('') + (rows.length > shown.length ? `<li class="status">상위 ${shown.length}개만 보여요. 지도를 확대해 범위를 좁혀 보세요.</li>` : '');
  if (!rows.length && !isLoading()) {
    $('#list').innerHTML = `<li class="status">${map.getZoom() < 12 ? '지도를 확대하면 실거래가를 불러와요.' : S.trades.size ? '이 화면 안에 조건에 맞는 거래가 없어요. 가격·면적·연차 조건이나 검색어를 바꾸거나 지도를 옮겨 보세요.' : '아직 불러온 거래가 없어요.'}</li>`;
  }
}

/* ---------- 상세 ---------- */
function chart(c) {
  const ts = c.all.filter((t) => S.filters.types.includes(t.type));
  if (!ts.length) return '';
  const W = 340, H = 170, P = { l: 40, r: 8, t: 10, b: 22 };
  const times = ts.map((t) => Date.parse(t.date));
  const t0 = Math.min(...times), t1 = Math.max(...times, t0 + 864e5);
  const ps = ts.map((t) => t.price);
  const lo = Math.min(...ps) * 0.95, hi = Math.max(...ps) * 1.05;
  const x = (t) => P.l + ((t - t0) / (t1 - t0)) * (W - P.l - P.r);
  const y = (p) => H - P.b - ((p - lo) / (hi - lo || 1)) * (H - P.t - P.b);
  const buckets = [...new Set(ts.map((t) => Math.round(t.area ?? 0)))].sort((a, b) => a - b);
  const color = (a) => AREA_COLORS[buckets.indexOf(Math.round(a ?? 0)) % AREA_COLORS.length];
  const ticks = [lo, (lo + hi) / 2, hi];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.name)} 거래가 분포">
    ${ticks.map((p) => `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(p)}" y2="${y(p)}"/><text x="${P.l - 4}" y="${y(p) + 3}" text-anchor="end">${short(Math.round(p))}</text>`).join('')}
    <text x="${P.l}" y="${H - 6}">${new Date(t0).toISOString().slice(0, 7)}</text>
    <text x="${W - P.r}" y="${H - 6}" text-anchor="end">${new Date(t1).toISOString().slice(0, 7)}</text>
    ${ts.map((t) => `<circle cx="${x(Date.parse(t.date)).toFixed(1)}" cy="${y(t.price).toFixed(1)}" r="4" fill="${color(t.area)}" fill-opacity="${tradeOk(t) ? 0.9 : 0.25}"><title>${t.date} ${won(t.price)} ${areaLabel(t.area)} ${t.floor ?? '-'}층</title></circle>`).join('')}
  </svg>
  <div class="legend">${buckets.map((a) => `<span><i style="background:${color(a)}"></i>${a}㎡(${pyeong(a)}평)</span>`).join('')}</div>`;
}

function showDetail(key, pan) {
  const c = S.complexes.get(key);
  if (!c) return;
  S.selected = key;
  const hits = c.hits, prices = hits.map((t) => t.price);
  const precisionText = { parcel: '번지 위치', dong: '법정동 위치(대략)', gu: '구 중심(대략)', demo: '데모 위치' }[c.precision] ?? '위치 미확인';
  $('#detailView').innerHTML = `<div class="detail">
    <button type="button" class="back" id="back">← 목록</button>
    <div><h2>${esc(c.name)}</h2><div class="where" style="color:var(--muted)">${TYPE_LABEL[c.type]} · ${esc(c.gu)} ${esc(c.dong)} ${esc(c.jibun)}${c.built ? ` · ${c.built}년 준공` : ''} · ${precisionText}</div></div>
    <div class="facts">
      <div><small>최근 거래</small><b>${won(hits[0].price)}</b></div>
      <div><small>조건 내 최저~최고</small><b>${short(Math.min(...prices))}~${short(Math.max(...prices))}</b></div>
      <div><small>조건 내 거래</small><b>${hits.length}건</b></div>
      <div><small>최근 평당가</small><b>${perPy(hits[0]) ? won(perPy(hits[0])) : '-'}</b></div>
      <div><small>조건 내 평당가 중앙값</small><b>${hits.some(perPy) ? won(median(hits.map(perPy).filter(Boolean))) : '-'}</b></div>
      <div><small>준공</small><b>${c.built ? `${c.built}년 (${new Date().getFullYear() - c.built}년차)` : '-'}</b></div>
    </div>
    ${chart(c)}
    <table class="trades"><thead><tr><th>계약일</th><th>거래가</th><th>전용면적</th><th>층</th></tr></thead><tbody>
      ${c.all.map((t) => `<tr class="${tradeOk(t) ? '' : 'out'}"><td>${t.date}</td><td>${won(t.price)}</td><td>${areaLabel(t.area)}</td><td>${t.floor ?? '-'}</td></tr>`).join('')}
    </tbody></table>
    <p class="src">흐리게 보이는 거래는 지금 가격·면적 조건 밖이에요. 자료: 국토교통부 실거래가 공개(신고 기준, 계약 후 30일 안에 신고되므로 최근 거래는 늦게 보일 수 있어요).</p>
  </div>`;
  $('#listView').hidden = true;
  $('#detailView').hidden = false;
  $('#back').onclick = showList;
  drawMarkers();
  if (pan && c.pos) map.panTo(c.pos);
  $('#panel').scrollTop = 0;
}
function showList() {
  S.selected = null;
  $('#detailView').hidden = true;
  $('#listView').hidden = false;
  drawMarkers();
  drawList();
}

/* ---------- 상태 표시 ---------- */
const isLoading = () => [...S.loaded.values()].includes('loading');
function setStatus(msg) {
  const loading = S.regions.filter((r) => S.loaded.get(r.code) === 'loading').map((r) => r.name);
  $('#status').textContent = msg || (loading.length ? `${loading.join(', ')} 실거래 불러오는 중…` : '');
}
function showNotice(html) { const n = $('#notice'); n.innerHTML = html; n.hidden = false; }
function showSetup() {
  showNotice('국토부 실거래가 API 키가 없어요. 공공데이터포털에서 「국토교통부_아파트 매매 실거래가 자료」 등을 활용 신청한 뒤 <code>DATA_GO_KR_KEY=발급키 node server.mjs</code>로 실행하세요. 키 없이 화면만 보려면 <code>DEMO=1 node server.mjs</code>.');
}

/* ---------- 필터 UI ---------- */
function syncControls() {
  const f = S.filters;
  document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', f.types.includes(b.dataset.type)));
  $('#pMin').value = f.min / 10000;
  $('#pMax').value = f.max / 10000;
  $('#area').value = f.area;
  $('#age').value = f.age;
  $('#q').value = f.q;
  $('#months').value = String(f.months);
  $('#sort').value = S.sort;
}
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  const t = b.dataset.type, f = S.filters;
  const next = f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t];
  if (!next.length) return; // 최소 하나는 남긴다
  f.types = next;
  syncControls(); writeUrl(); resetData();
}));
function readPrice() {
  let lo = Math.round(Number($('#pMin').value || 0) * 10000), hi = Math.round(Number($('#pMax').value || 999) * 10000);
  if (lo > hi) [lo, hi] = [hi, lo];
  S.filters.min = lo; S.filters.max = hi;
  syncControls(); writeUrl(); rebuild();
}
$('#pMin').addEventListener('change', readPrice);
$('#pMax').addEventListener('change', readPrice);
$('#area').addEventListener('change', (e) => { S.filters.area = e.target.value; writeUrl(); rebuild(); });
$('#age').addEventListener('change', (e) => { S.filters.age = e.target.value; writeUrl(); rebuild(); });
let qTimer;
$('#q').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.filters.q = e.target.value.trim(); writeUrl(); rebuild(); }, 200); });
$('#months').addEventListener('change', (e) => { S.filters.months = Number(e.target.value); writeUrl(); resetData(); });
$('#sort').addEventListener('change', (e) => { S.sort = e.target.value; writeUrl(); drawList(); });
$('#jump').addEventListener('change', (e) => {
  const r = S.regions.find((x) => x.code === e.target.value);
  if (r) map.setView([r.lat, r.lng], 14);
  e.target.value = '';
});
$('#list').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-key]');
  if (b) showDetail(b.dataset.key, true);
});
map.on('moveend', () => { writeUrl(); drawGu(); drawList(); ensureVisible(); });

/* ---------- 시작 ---------- */
(async function start() {
  syncControls();
  const [cfg, regions] = await Promise.all([fetch('/api/config').then((r) => r.json()), fetch('regions.json').then((r) => r.json())]);
  S.cfg = cfg; S.regions = regions;
  $('#jump').insertAdjacentHTML('beforeend', regions.map((r) => `<option value="${r.code}">${r.name}</option>`).join(''));
  const mode = $('#mode');
  if (cfg.demo) { mode.textContent = '데모 데이터'; mode.classList.add('demo'); showNotice('데모 모드예요. 단지 이름, 위치, 가격은 모두 가상입니다. 실제 실거래가를 보려면 API 키로 실행하세요.'); }
  else if (!cfg.hasKey) { mode.textContent = 'API 키 없음'; mode.classList.add('demo'); showSetup(); }
  else { mode.textContent = cfg.parcelLevel ? '국토부 실거래가 · 번지 위치' : '국토부 실거래가 · 동 단위 위치'; }
  drawGu();
  ensureVisible();
})();
