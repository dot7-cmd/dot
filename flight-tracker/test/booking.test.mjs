import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../lib/store.mjs';
import { makeDemoDuffel } from '../lib/demo.mjs';
import { runCheck, summarizeOffer } from '../lib/duffel.mjs';
import { reviewOffer, createBooking } from '../lib/booking.mjs';
import { alertKinds, bookingAllowed, isDue, modeFromToken, priceMatches, validateWatch } from '../lib/rules.mjs';

const future = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const PAX = { title: 'mr', given_name: 'GILDONG', family_name: 'HONG', born_on: '1990-01-01', gender: 'm', email: 'a@example.com', phone_number: '+821012345678' };
const DEMO_ENV = { DEMO: true };

function setup() {
  const store = openStore(null);
  const duffel = makeDemoDuffel();
  const w = store.update((db) => { const x = { id: 'w1', origin: 'ICN', destination: 'NRT', depart_date: future(30), return_date: null, adults: 1, cabin_class: 'economy', max_connections: 1, target_price: null, drop_alert_percent: 5 }; db.watches.push(x); return x; });
  return { store, duffel, w };
}
async function reviewed() {
  const s = setup();
  const r = await reviewOffer(s.duffel, s.store, s.w.id);
  return { ...s, r, input: { approvalToken: r.approvalToken, offerId: r.offer.id, amount: r.offer.total_amount, currency: r.offer.total_currency, passengers: [PAX], confirm: true } };
}

test('규칙: 토큰 모드와 실거래 차단', () => {
  assert.equal(modeFromToken('duffel_test_x'), 'test');
  assert.equal(modeFromToken('duffel_live_x'), 'live');
  assert.equal(bookingAllowed(undefined, 'true'), false);
  assert.equal(bookingAllowed('duffel_test_x', undefined), true);
  assert.equal(bookingAllowed('duffel_live_x', undefined), false);
  assert.equal(bookingAllowed('duffel_live_x', 'true'), true);
  assert.equal(priceMatches({ amount: '100.0', currency: 'krw' }, { amount: '100', currency: 'KRW' }), true);
  assert.equal(priceMatches({ amount: '100', currency: 'KRW' }, { amount: '101', currency: 'KRW' }), false);
});

test('규칙: 알림 종류와 확인 주기', () => {
  assert.deepEqual(alertKinds({ price: 90, targetPrice: 100, previousPrice: 100, dropPercent: 5 }), ['below_target', 'price_drop']);
  assert.deepEqual(alertKinds({ price: 99, targetPrice: null, previousPrice: 100, dropPercent: 5 }), []);
  const now = new Date('2026-01-01T01:00:00Z');
  assert.equal(isDue(null, 30, now), true);
  assert.equal(isDue('2026-01-01T00:40:00Z', 30, now), false);
  assert.equal(isDue('2026-01-01T00:30:00Z', 30, now), true);
  assert.ok(validateWatch({ origin: 'ICN', destination: 'ICN', depart_date: '2000-01-01', adults: 0, cabin_class: 'x', max_connections: 5, drop_alert_percent: 0 }).length >= 5);
});

test('가격 확인은 스냅샷만 쌓고 예매하지 않는다', async () => {
  const { store, duffel, w } = setup();
  store.update((db) => { db.watches[0].target_price = 10_000_000; });
  const r = await runCheck(duffel, store, w);
  assert.equal(r.found, true);
  const db = store.read();
  assert.equal(db.snapshots.length, 1);
  assert.equal(db.alerts[0].kind, 'below_target');
  assert.equal(db.bookings.length, 0);
  assert.equal(db.approvals.length, 0);
});

test('승인하면 예매되고, 같은 승인은 두 번 쓸 수 없다', async () => {
  const { duffel, store, input } = await reviewed();
  const [a, b] = await Promise.all([createBooking(duffel, store, input, DEMO_ENV), createBooking(duffel, store, input, DEMO_ENV)]);
  const ok = [a, b].filter((x) => x.status === 'confirmed');
  assert.equal(ok.length, 1);
  assert.match(ok[0].bookingReference, /^DEMO/);
  assert.equal(store.read().bookings.length, 1);
});

test('동의 체크 없이는 예매하지 않는다', async () => {
  const { duffel, store, input } = await reviewed();
  const r = await createBooking(duffel, store, { ...input, confirm: false }, DEMO_ENV);
  assert.equal(r.status, 'error');
  assert.equal(store.read().bookings.length, 0);
  assert.equal(store.read().approvals[0].used_at, null);
});

test('승인한 금액과 다르면 예매하지 않는다', async () => {
  const { duffel, store, input } = await reviewed();
  const r = await createBooking(duffel, store, { ...input, amount: String(Number(input.amount) - 1000) }, DEMO_ENV);
  assert.equal(r.status, 'error');
  assert.equal(store.read().bookings.length, 0);
});

test('항공사 쪽 가격이 바뀌면 예매하지 않는다', async () => {
  const s = await reviewed();
  const changed = async (path, opts) => {
    const o = await s.duffel(path, opts);
    return path.startsWith('/air/offers/') ? { ...o, total_amount: String(Number(o.total_amount) + 5000) } : o;
  };
  const r = await createBooking(changed, s.store, s.input, DEMO_ENV);
  assert.equal(r.status, 'price_changed');
  assert.equal(s.store.read().bookings.length, 0);
});

test('실거래 토큰은 BOOKING_LIVE_ENABLED 없이 막힌다', async () => {
  const { duffel, store, input } = await reviewed();
  let ordered = false;
  const spy = async (p, o) => { if (p === '/air/orders') ordered = true; return duffel(p, o); };
  const r = await createBooking(spy, store, input, { DUFFEL_ACCESS_TOKEN: 'duffel_live_x' });
  assert.equal(r.status, 'error');
  assert.equal(ordered, false);
});

test('승객 정보가 잘못되면 승인을 쓰지 않고 돌려보낸다', async () => {
  const { duffel, store, input } = await reviewed();
  const r = await createBooking(duffel, store, { ...input, passengers: [{ ...PAX, phone_number: '010-1234' }] }, DEMO_ENV);
  assert.match(r.message, /전화번호/);
  assert.equal(store.read().approvals[0].used_at, null);
});

test('summarizeOffer: 경유와 편명', () => {
  const s = summarizeOffer({ id: 'o', total_amount: 10, total_currency: 'KRW', slices: [{ segments: [
    { origin: { iata_code: 'ICN' }, destination: { iata_code: 'PVG' }, departing_at: 'a', marketing_carrier: { iata_code: 'MU', name: 'China Eastern' }, marketing_carrier_flight_number: '5042' },
    { origin: { iata_code: 'PVG' }, destination: { iata_code: 'CDG' }, arriving_at: 'b', marketing_carrier: { iata_code: 'MU', name: 'China Eastern' }, marketing_carrier_flight_number: '553' },
  ] }], passengers: [{ id: 'p1' }] });
  assert.equal(s.slices[0].origin, 'ICN');
  assert.equal(s.slices[0].destination, 'CDG');
  assert.equal(s.stops, 1);
  assert.deepEqual(s.slices[0].flights, ['MU5042', 'MU553']);
  assert.equal(s.carriers, 'China Eastern');
  assert.deepEqual(s.passenger_ids, ['p1']);
});
