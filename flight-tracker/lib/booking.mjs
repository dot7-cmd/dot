// 예매 검토 → 1회용 승인 → 사용자가 승인하면 그때만 주문. 자동 예매 경로는 없다.
import { bookingAllowed, modeFromToken, priceMatches, validatePassenger } from './rules.mjs';
import { DuffelError, searchCheapest, summarizeOffer } from './duffel.mjs';

const APPROVAL_MINUTES = 15;

/** 최신 최저가를 다시 조회해 그 금액에 대한 1회용 승인 토큰을 만든다. */
export async function reviewOffer(duffel, store, watchId, offerId) {
  const w = store.read().watches.find((x) => x.id === watchId);
  if (!w) return { ok: false, message: '추적을 찾을 수 없어요.' };
  let offer = null, priceChanged = false;
  if (offerId) {
    try {
      const s = summarizeOffer(await duffel(`/air/offers/${encodeURIComponent(offerId)}?return_available_services=false`));
      if (!s.expires_at || Date.parse(s.expires_at) > Date.now() + 60_000) offer = s;
    } catch (e) { if (e instanceof DuffelError && e.status === 429) throw e; }
  }
  if (!offer) { offer = await searchCheapest(duffel, w); priceChanged = Boolean(offerId); }
  if (!offer) return { ok: false, message: '지금 조건에 맞는 항공편이 없어요.' };
  const expires = Math.min(Date.now() + APPROVAL_MINUTES * 60_000, offer.expires_at ? Date.parse(offer.expires_at) : Infinity);
  const approval = store.update((db) => {
    const a = { id: store.id(), watch_id: w.id, offer_id: offer.id, amount: offer.total_amount, currency: offer.total_currency, created_at: new Date().toISOString(), expires_at: new Date(expires).toISOString(), used_at: null };
    db.approvals.push(a);
    return a;
  });
  return { ok: true, offer, priceChanged, approvalToken: approval.id, approvalExpiresAt: approval.expires_at, adults: w.adults };
}

/**
 * 사용자가 화면에서 금액을 확인하고 '승인하고 예매'를 눌렀을 때만 호출된다.
 * - 승인 토큰은 한 번만 쓸 수 있다(두 번 눌러도 주문은 하나).
 * - 승인한 금액과 지금 금액이 다르면 예매하지 않는다.
 * - 실거래 토큰은 BOOKING_LIVE_ENABLED=true 가 아니면 막는다.
 */
export async function createBooking(duffel, store, input, env) {
  const { approvalToken, offerId, amount, currency, passengers, confirm } = input ?? {};
  const token = env.DUFFEL_ACCESS_TOKEN, mode = env.DEMO ? 'demo' : modeFromToken(token);
  if (confirm !== true) return { status: 'error', message: '예매 승인 확인란에 체크해 주세요.' };
  if (!env.DEMO && !bookingAllowed(token, env.BOOKING_LIVE_ENABLED)) {
    return { status: 'error', message: '실거래 예매가 꺼져 있어요. 테스트 토큰을 쓰거나 BOOKING_LIVE_ENABLED=true로 실행하세요.' };
  }
  if (!Array.isArray(passengers) || !passengers.length || passengers.length > 9) return { status: 'error', message: '승객 정보를 입력해 주세요.' };
  for (const [i, p] of passengers.entries()) {
    const bad = validatePassenger(p);
    if (bad.length) return { status: 'error', message: `승객 ${i + 1}: ${bad.join(', ')} 확인이 필요해요.` };
  }

  // 1회용 승인을 원자적으로 사용 처리한다(동기 update 안에서 확인+표시).
  const approval = store.update((db) => {
    const a = db.approvals.find((x) => x.id === approvalToken && x.offer_id === offerId && !x.used_at);
    if (!a || Date.parse(a.expires_at) < Date.now()) return null;
    a.used_at = new Date().toISOString();
    return { ...a };
  });
  if (!approval) return { status: 'error', message: '이미 사용했거나 만료된 승인이에요. 예매를 다시 검토해 주세요.' };
  if (!priceMatches({ amount: approval.amount, currency: approval.currency }, { amount, currency })) {
    return { status: 'error', message: '승인한 금액이 맞지 않아요. 다시 검토해 주세요.' };
  }

  let offer;
  try { offer = summarizeOffer(await duffel(`/air/offers/${encodeURIComponent(offerId)}`)); }
  catch { return { status: 'price_changed', message: '항공편이 만료됐거나 더 이상 예매할 수 없어요. 다시 검토해 주세요.' }; }
  if (!priceMatches({ amount, currency }, { amount: offer.total_amount, currency: offer.total_currency })) {
    return { status: 'price_changed', message: `가격이 ${offer.total_amount} ${offer.total_currency}로 바뀌어서 예매하지 않았어요. 다시 검토해 주세요.` };
  }
  if (offer.passenger_ids.length !== passengers.length) return { status: 'error', message: '승객 수가 항공편과 맞지 않아요.' };

  const booking = store.update((db) => {
    const b = { id: store.id(), watch_id: approval.watch_id, approval_id: approval.id, offer_id: offer.id, amount: Number(offer.total_amount), currency: offer.total_currency, status: 'pending', mode, created_at: new Date().toISOString(), offer: { ...offer, passenger_ids: undefined } };
    db.bookings.push(b);
    return b;
  });
  const setBooking = (patch) => store.update((db) => Object.assign(db.bookings.find((b) => b.id === booking.id), patch));
  try {
    const order = await duffel('/air/orders', {
      method: 'POST',
      body: {
        type: 'instant',
        selected_offers: [offer.id],
        passengers: passengers.map((p, i) => ({ id: offer.passenger_ids[i], title: p.title, given_name: p.given_name, family_name: p.family_name, born_on: p.born_on, gender: p.gender, email: p.email, phone_number: p.phone_number })),
        payments: [{ type: 'balance', amount: offer.total_amount, currency: offer.total_currency }],
      },
    });
    setBooking({ status: 'confirmed', order_id: order.id, booking_reference: order.booking_reference ?? '' });
    return { status: 'confirmed', bookingReference: String(order.booking_reference ?? ''), mode };
  } catch (e) {
    const message = e instanceof DuffelError ? e.message : '예매 중 오류가 났어요.';
    setBooking({ status: 'failed', error: message });
    return { status: 'error', message };
  }
}
