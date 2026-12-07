// 실거래가 지도 로컬 서버 (Node 18+, 외부 패키지 없음)
//   DATA_GO_KR_KEY=<공공데이터포털 일반 인증키(Decoding)> node server.mjs
//   선택: VWORLD_KEY=<브이월드 API 키>  → 번지 단위 위치
//   데모: DEMO=1 node server.mjs        → 가상 데이터로 화면만 확인
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENDPOINTS, fetchMonth, normalize, recentMonths } from './lib/molit.mjs';
import { demoTrades } from './lib/demo.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const CACHE = path.join(ROOT, '.cache');
const PORT = Number(process.env.PORT || 5173);
const KEY = process.env.DATA_GO_KR_KEY || '';
const VWORLD = process.env.VWORLD_KEY || '';
const DEMO = process.env.DEMO === '1';
const REGIONS = JSON.parse(await fs.readFile(path.join(PUBLIC, 'regions.json'), 'utf8'));
const REGION = Object.fromEntries(REGIONS.map((r) => [r.code, r]));

await fs.mkdir(path.join(CACHE, 'trades'), { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/* ---------- 실거래 (월 단위 캐시) ---------- */
async function monthTrades(type, lawd, ym) {
  const file = path.join(CACHE, 'trades', `${type}_${lawd}_${ym}.json`);
  const recent = recentMonths(2).includes(ym); // 신고 기한(30일) 때문에 최근 두 달은 6시간마다 갱신
  try {
    const st = await fs.stat(file);
    if (!recent || Date.now() - st.mtimeMs < 6 * 3600e3) return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {}
  const raw = await fetchMonth({ type, lawd, ym, serviceKey: KEY });
  const items = raw.map((it) => normalize(type, it, lawd, REGION[lawd].name)).filter(Boolean);
  await fs.writeFile(file, JSON.stringify(items));
  return items;
}

async function handleTrades(url, res) {
  const lawd = url.searchParams.get('lawd') ?? '';
  const months = Math.min(24, Math.max(1, Number(url.searchParams.get('months') || 3)));
  const types = (url.searchParams.get('types') || 'apt').split(',').filter((t) => ENDPOINTS[t]);
  if (!REGION[lawd]) return json(res, 400, { error: '지원하지 않는 지역 코드예요.' });
  if (!types.length) return json(res, 400, { error: '주택 유형을 하나 이상 고르세요.' });
  const yms = recentMonths(months);
  if (DEMO) return json(res, 200, { demo: true, months: yms, items: demoTrades(REGION[lawd], types, yms), errors: [] });
  if (!KEY) return json(res, 503, { error: 'DATA_GO_KR_KEY가 설정되지 않았어요. README의 실행 방법을 확인하세요.', setup: true });

  const items = [], errors = [];
  // 공공데이터포털 부하를 줄이려고 동시에 3개까지만 요청
  const jobs = types.flatMap((t) => yms.map((ym) => [t, ym]));
  let i = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (i < jobs.length) {
      const [t, ym] = jobs[i++];
      try { items.push(...(await monthTrades(t, lawd, ym))); }
      catch (e) { errors.push(`${REGION[lawd].name} ${ym} ${t}: ${e.message}`); console.error('[trades]', lawd, ym, t, e.message); }
    }
  }));
  json(res, 200, { demo: false, months: yms, items, errors });
}

/* ---------- 위치 찾기 (파일 캐시) ---------- */
const GEO_FILE = path.join(CACHE, 'geo.json');
let geo = {};
try { geo = JSON.parse(await fs.readFile(GEO_FILE, 'utf8')); } catch {}
let geoDirty = false;
setInterval(() => { if (geoDirty) { geoDirty = false; fs.writeFile(GEO_FILE, JSON.stringify(geo)).catch(() => {}); } }, 3000).unref();

let nominatimChain = Promise.resolve();
function nominatim(q) {
  // 이용 정책: 초당 1건 이하, 식별 가능한 User-Agent
  const run = nominatimChain.then(async () => {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=kr&accept-language=ko&q=${encodeURIComponent(q)}`, {
      headers: { 'user-agent': 'realestate-map-local/1.0 (personal use)' },
    });
    await new Promise((ok) => setTimeout(ok, 1100));
    if (!r.ok) throw new Error(`Nominatim HTTP ${r.status}`);
    const [hit] = await r.json();
    return hit ? { lat: +hit.lat, lng: +hit.lon } : null;
  });
  nominatimChain = run.catch(() => {});
  return run;
}

async function vworldParcel(address) {
  const u = `https://api.vworld.kr/req/address?service=address&request=getcoord&version=2.0&crs=epsg:4326&refine=true&simple=true&format=json&type=parcel&key=${encodeURIComponent(VWORLD)}&address=${encodeURIComponent(address)}`;
  const r = await fetch(u);
  const j = await r.json();
  const p = j?.response?.result?.point;
  return j?.response?.status === 'OK' && p ? { lat: +p.y, lng: +p.x } : null;
}

async function locate({ gu, dong, jibun }) {
  const city = '서울특별시';
  if (VWORLD && jibun) {
    const k = `p|${gu}|${dong}|${jibun}`;
    if (!(k in geo)) {
      try { geo[k] = await vworldParcel(`${city} ${gu} ${dong} ${jibun}`); geoDirty = true; }
      catch (e) { console.error('[vworld]', e.message); }
    }
    if (geo[k]) return { ...geo[k], precision: 'parcel' };
  }
  const k = `d|${gu}|${dong}`;
  if (!(k in geo)) {
    try { geo[k] = await nominatim(`${dong}, ${gu}, ${city}`); geoDirty = true; }
    catch (e) { console.error('[nominatim]', e.message); }
  }
  if (geo[k]) return { ...geo[k], precision: 'dong' };
  const r = REGIONS.find((x) => x.name === gu);
  return r ? { lat: r.lat, lng: r.lng, precision: 'gu' } : null;
}

async function handleGeocode(req, res) {
  let body = '';
  for await (const c of req) { body += c; if (body.length > 2e6) return json(res, 413, { error: '요청이 너무 커요.' }); }
  const { places = [] } = JSON.parse(body || '{}');
  const out = {};
  for (const p of places.slice(0, 400)) out[p.key] = await locate(p);
  json(res, 200, { results: out, parcelLevel: Boolean(VWORLD) });
}

/* ---------- 정적 파일 ---------- */
async function serveStatic(url, res) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'forbidden' });
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { json(res, 404, { error: 'not found' }); }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/config') return json(res, 200, { demo: DEMO, hasKey: Boolean(KEY), parcelLevel: Boolean(VWORLD) });
    if (url.pathname === '/api/trades') return await handleTrades(url, res);
    if (url.pathname === '/api/geocode' && req.method === 'POST') return await handleGeocode(req, res);
    return await serveStatic(url, res);
  } catch (e) {
    console.error(e);
    json(res, 500, { error: '서버 오류가 발생했어요.' });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`실거래가 지도: http://localhost:${PORT}  (${DEMO ? '데모 데이터' : KEY ? '국토부 실거래가 API' : 'API 키 없음'}${VWORLD ? ', 브이월드 번지 위치' : ''})`);
});
