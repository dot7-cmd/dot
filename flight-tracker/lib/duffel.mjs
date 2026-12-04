// Duffel API 클라이언트. fetchImpl을 바꿔 끼우면 테스트·데모에서 실제 호출 없이 동작한다.
import { alertKinds } from './rules.mjs';

export class DuffelError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

export function makeDuffel({ token, fetchImpl = fetch }) {
  return async function duffel(path, { method = 'GET', body } = {}) {
    if (!token) throw new DuffelError(500, 'DUFFEL_ACCESS_TOKEN이 설정되지 않았어요.');
    const res = await fetchImpl(`https://api.duffel.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Duffel-Version': 'v2', Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify({ data: body }) } : {}),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = json?.errors?.[0];
      if (res.status === 429) throw new DuffelError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.', 'rate_limited');
      throw new DuffelError(res.status, err?.message ?? `Duffel 오류 (${res.status})`, err?.code);
    }
    return json.data;
  };
}

export function summarizeOffer(o) {
  const slices = (o.slices ?? []).map((s) => {
    const segs = s.segments ?? [];
    const first = segs[0] ?? {}, last = segs[segs.length - 1] ?? {};
    return {
      origin: s.origin?.iata_code ?? first.origin?.iata_code ?? '',
      destination: s.destination?.iata_code ?? last.destination?.iata_code ?? '',
      departing_at: first.departing_at ?? '',
      arriving_at: last.arriving_at ?? '',
      duration: s.duration ?? null,
      stops: Math.max(0, segs.length - 1),
      flights: segs.map((g) => `${g.marketing_carrier?.iata_code ?? ''}${g.marketing_carrier_flight_number ?? ''}`),
    };
  });
  const carriers = new Set();
  for (const s of o.slices ?? []) for (const g of s.segments ?? []) if (g.marketing_carrier?.name) carriers.add(g.marketing_carrier.name);
  if (!carriers.size && o.owner?.name) carriers.add(o.owner.name);
  return {
    id: o.id,
    total_amount: String(o.total_amount),
    total_currency: o.total_currency,
    expires_at: o.expires_at ?? null,
    carriers: [...carriers].join(', '),
    slices,
    stops: slices.reduce((n, s) => Math.max(n, s.stops), 0),
    duration: slices[0]?.duration ?? null,
    refundable: o.conditions?.refund_before_departure ? Boolean(o.conditions.refund_before_departure.allowed) : null,
    changeable: o.conditions?.change_before_departure ? Boolean(o.conditions.change_before_departure.allowed) : null,
    passenger_ids: (o.passengers ?? []).map((p) => p.id),
  };
}

export async function searchCheapest(duffel, w) {
  const slices = [{ origin: w.origin, destination: w.destination, departure_date: w.depart_date }];
  if (w.return_date) slices.push({ origin: w.destination, destination: w.origin, departure_date: w.return_date });
  const data = await duffel('/air/offer_requests?return_offers=true&supplier_timeout=20000', {
    method: 'POST',
    body: { slices, passengers: Array.from({ length: w.adults }, () => ({ type: 'adult' })), cabin_class: w.cabin_class, max_connections: w.max_connections },
  });
  const offers = data?.offers ?? [];
  if (!offers.length) return null;
  offers.sort((a, b) => Number(a.total_amount) - Number(b.total_amount));
  return summarizeOffer(offers[0]);
}

/** 가격 1회 확인: 스냅샷과 알림을 저장한다. 예매는 절대 하지 않는다. */
export async function runCheck(duffel, store, w) {
  const now = new Date().toISOString();
  const cheapest = await searchCheapest(duffel, w);
  return store.update((db) => {
    const watch = db.watches.find((x) => x.id === w.id);
    if (!watch) return { found: false };
    watch.last_checked_at = now;
    if (!cheapest) return { found: false };
    const prev = db.snapshots.filter((s) => s.watch_id === w.id).at(-1);
    const { passenger_ids: _p, ...summary } = cheapest;
    const snap = { id: store.id(), watch_id: w.id, checked_at: now, amount: Number(cheapest.total_amount), currency: cheapest.total_currency, offer: summary };
    db.snapshots.push(snap);
    const price = snap.amount, prevPrice = prev ? prev.amount : null;
    const kinds = alertKinds({ price, targetPrice: watch.target_price, previousPrice: prevPrice, dropPercent: watch.drop_alert_percent });
    const fmt = (n) => `${n.toLocaleString('ko-KR')} ${snap.currency}`;
    const route = `${watch.origin} → ${watch.destination}`;
    for (const kind of kinds) {
      db.alerts.push({
        id: store.id(), watch_id: w.id, kind, created_at: now, read: false,
        message: kind === 'below_target'
          ? `${route} 최저가 ${fmt(price)}: 목표가 ${fmt(watch.target_price)} 이하예요.`
          : `${route} 최저가가 ${fmt(prevPrice)}에서 ${fmt(price)}로 ${(((prevPrice - price) / prevPrice) * 100).toFixed(1)}% 내렸어요.`,
      });
    }
    return { found: true, price, currency: snap.currency, alerts: kinds.length };
  });
}
