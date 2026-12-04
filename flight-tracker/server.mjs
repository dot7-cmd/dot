// 항공권 가격 추적 로컬 서버. 설치할 패키지 없음(Node 18+).
//   DUFFEL_ACCESS_TOKEN  Duffel 토큰(duffel_test_… 는 테스트 모드, 무료·가상)
//   DEMO=1               토큰 없이 가짜 항공편으로 실행
//   BOOKING_LIVE_ENABLED=true  실거래 토큰으로 예매를 허용(기본 꺼짐)
//   CHECK_MINUTES        자동 확인 간격(기본 30분)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './lib/store.mjs';
import { makeDuffel, runCheck, DuffelError } from './lib/duffel.mjs';
import { makeDemoDuffel } from './lib/demo.mjs';
import { reviewOffer, createBooking } from './lib/booking.mjs';
import { isDue, modeFromToken, validateWatch } from './lib/rules.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const env = { DUFFEL_ACCESS_TOKEN: process.env.DUFFEL_ACCESS_TOKEN, DEMO: process.env.DEMO === '1', BOOKING_LIVE_ENABLED: process.env.BOOKING_LIVE_ENABLED };
const PORT = Number(process.env.PORT) || 5174;
const CHECK_MINUTES = Number(process.env.CHECK_MINUTES) || 30;
const store = openStore(join(ROOT, 'data', env.DEMO ? 'demo.json' : 'db.json'));
const duffel = env.DEMO ? makeDemoDuffel() : makeDuffel({ token: env.DUFFEL_ACCESS_TOKEN });
const mode = env.DEMO ? 'demo' : env.DUFFEL_ACCESS_TOKEN ? modeFromToken(env.DUFFEL_ACCESS_TOKEN) : 'none';

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
async function readBody(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw new Error('too large'); }
  return s ? JSON.parse(s) : {};
}
const errMsg = (e) => (e instanceof DuffelError || e?.status ? e.message : '처리 중 오류가 났어요.');

function watchView(db, w) {
  const snaps = db.snapshots.filter((s) => s.watch_id === w.id);
  const last = snaps.at(-1);
  return { ...w, latest: last ? { amount: last.amount, currency: last.currency, checked_at: last.checked_at, offer_id: last.offer.id } : null, lowest: snaps.length ? Math.min(...snaps.map((s) => s.amount)) : null, history: snaps.slice(-60).map((s) => [s.checked_at, s.amount]) };
}

const checking = new Set();
async function check(w) {
  if (checking.has(w.id)) return { found: false, busy: true };
  checking.add(w.id);
  try { return await runCheck(duffel, store, w); } finally { checking.delete(w.id); }
}

const api = {
  'GET /api/config': () => ({ mode, liveBooking: mode === 'live' && env.BOOKING_LIVE_ENABLED === 'true', checkMinutes: CHECK_MINUTES }),
  'GET /api/places': async (_, q) => {
    const query = (q.get('q') || '').trim();
    if (query.length < 2) return { items: [] };
    const places = await duffel(`/places/suggestions?query=${encodeURIComponent(query)}`);
    return { items: places.filter((p) => p.iata_code).slice(0, 8).map((p) => ({ iata: p.iata_code, name: p.name ?? '', city: p.city_name ?? p.city?.name ?? '' })) };
  },
  'GET /api/watches': () => { const db = store.read(); return { items: db.watches.map((w) => watchView(db, w)) }; },
  'POST /api/watches': async (body) => {
    const w = {
      origin: String(body.origin ?? '').toUpperCase(), destination: String(body.destination ?? '').toUpperCase(),
      depart_date: body.depart_date, return_date: body.return_date || null, adults: Number(body.adults ?? 1),
      cabin_class: body.cabin_class ?? 'economy', max_connections: Number(body.max_connections ?? 1),
      target_price: body.target_price ? Number(body.target_price) : null, drop_alert_percent: Number(body.drop_alert_percent ?? 5),
    };
    const errors = validateWatch(w);
    if (errors.length) return [400, { error: errors.join(' ') }];
    const saved = store.update((db) => { const x = { id: store.id(), ...w, created_at: new Date().toISOString(), last_checked_at: null }; db.watches.push(x); return x; });
    check(saved).catch((e) => console.error('[check]', e.message));
    return { item: saved };
  },
  'GET /api/alerts': () => ({ items: store.read().alerts.slice(-50).reverse() }),
  'POST /api/alerts/read': () => store.update((db) => { db.alerts.forEach((a) => (a.read = true)); return { ok: true }; }),
  'GET /api/bookings': () => ({ items: store.read().bookings.slice().reverse() }),
  'POST /api/book': async (body) => createBooking(duffel, store, body, env),
};
const watchApi = {
  GET: (w) => { const db = store.read(); return { item: watchView(db, w), snapshots: db.snapshots.filter((s) => s.watch_id === w.id).slice(-30).reverse() }; },
  DELETE: (w) => store.update((db) => { db.watches = db.watches.filter((x) => x.id !== w.id); return { ok: true }; }),
  'POST check': async (w) => { const r = await check(w); return { ok: true, message: r.busy ? '이미 확인 중이에요.' : r.found ? '가격을 확인했어요.' : '조건에 맞는 항공편이 없어요.' }; },
  'POST review': async (w, body) => reviewOffer(duffel, store, w.id, body.offerId),
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST' && req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, { error: 'JSON만 받아요.' });
      const body = req.method === 'POST' ? await readBody(req) : {};
      const m = url.pathname.match(/^\/api\/watches\/([\w-]+)(?:\/(check|review))?$/);
      if (m) {
        const w = store.read().watches.find((x) => x.id === m[1]);
        if (!w) return json(res, 404, { error: '추적을 찾을 수 없어요.' });
        const h = watchApi[m[2] ? `${req.method} ${m[2]}` : req.method];
        if (!h) return json(res, 405, { error: 'method' });
        return json(res, 200, await h(w, body));
      }
      const h = api[`${req.method} ${url.pathname}`];
      if (!h) return json(res, 404, { error: 'not found' });
      const out = await h(body, url.searchParams);
      return Array.isArray(out) ? json(res, out[0], out[1]) : json(res, 200, out);
    }
    const file = normalize(join(ROOT, 'public', url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(join(ROOT, 'public'))) return json(res, 403, { error: 'forbidden' });
    const data = await readFile(file).catch(() => null);
    if (!data) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    console.error('[api]', req.method, url.pathname, e.message);
    json(res, e instanceof SyntaxError ? 400 : 502, { error: errMsg(e) });
  }
});

// 서버가 켜져 있는 동안 1분마다 확인 시각이 된 추적을 하나씩 확인한다.
async function sweep() {
  if (mode === 'none') return;
  for (const w of store.read().watches) {
    if (w.depart_date < new Date().toISOString().slice(0, 10)) continue;
    if (!isDue(w.last_checked_at, CHECK_MINUTES, new Date())) continue;
    try { await check(w); } catch (e) { console.error('[sweep]', w.origin, w.destination, e.message); }
  }
}
setInterval(sweep, 60_000).unref?.();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`항공권 가격 추적: http://localhost:${PORT}  (모드: ${mode}, ${CHECK_MINUTES}분마다 확인)`);
  if (mode === 'none') console.log('DUFFEL_ACCESS_TOKEN이 없어요. 토큰 없이 보려면 DEMO=1로 실행하세요.');
  sweep();
});
