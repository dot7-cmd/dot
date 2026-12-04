// 입출력 없는 순수 규칙. 서버와 테스트가 함께 쓴다.

/** duffel_test_ 로 시작하는 토큰은 테스트 모드(가상 항공편·가상 결제). */
export function modeFromToken(token) {
  return token?.startsWith('duffel_test_') ? 'test' : 'live';
}

/** 실거래(live) 예매는 BOOKING_LIVE_ENABLED=true 일 때만 허용한다. */
export function bookingAllowed(token, liveFlag) {
  if (!token) return false;
  if (modeFromToken(token) === 'test') return true;
  return liveFlag === 'true';
}

/** 승인한 금액과 다시 조회한 금액이 정확히 같아야 한다(금액·통화). */
export function priceMatches(approved, current) {
  return Number(approved.amount) === Number(current.amount) &&
    String(approved.currency).toUpperCase() === String(current.currency).toUpperCase();
}

export function alertKinds({ price, targetPrice, previousPrice, dropPercent }) {
  const kinds = [];
  if (targetPrice != null && price <= targetPrice) kinds.push('below_target');
  if (previousPrice != null && previousPrice > 0 && ((previousPrice - price) / previousPrice) * 100 >= dropPercent) kinds.push('price_drop');
  return kinds;
}

export function isDue(lastCheckedAt, intervalMinutes, now) {
  if (!lastCheckedAt) return true;
  return now.getTime() - new Date(lastCheckedAt).getTime() >= intervalMinutes * 60_000;
}

const IATA = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 추적 조건 검증. 오류 문구 배열을 돌려준다(비어 있으면 통과). */
export function validateWatch(w, today = new Date().toISOString().slice(0, 10)) {
  const e = [];
  if (!IATA.test(w.origin ?? '')) e.push('출발 공항 코드(3글자)를 확인해 주세요.');
  if (!IATA.test(w.destination ?? '')) e.push('도착 공항 코드(3글자)를 확인해 주세요.');
  if (w.origin && w.origin === w.destination) e.push('출발지와 도착지가 같아요.');
  if (!DATE.test(w.depart_date ?? '') || w.depart_date < today) e.push('출발일은 오늘 이후여야 해요.');
  if (w.return_date && (!DATE.test(w.return_date) || w.return_date < w.depart_date)) e.push('귀국일은 출발일 이후여야 해요.');
  if (!(Number.isInteger(w.adults) && w.adults >= 1 && w.adults <= 9)) e.push('성인 인원은 1~9명이에요.');
  if (!['economy', 'premium_economy', 'business', 'first'].includes(w.cabin_class)) e.push('좌석 등급을 확인해 주세요.');
  if (!(Number.isInteger(w.max_connections) && w.max_connections >= 0 && w.max_connections <= 2)) e.push('경유 횟수는 0~2회예요.');
  if (w.target_price != null && !(w.target_price > 0)) e.push('목표가는 0보다 커야 해요.');
  if (!(w.drop_alert_percent >= 1 && w.drop_alert_percent <= 90)) e.push('하락 알림 기준은 1~90%예요.');
  return e;
}

const NAME = /^[A-Za-z][A-Za-z \-']{0,39}$/;
/** 승객 정보 검증(Duffel 주문 형식). */
export function validatePassenger(p) {
  const e = [];
  if (!['mr', 'ms', 'mrs', 'miss'].includes(p.title)) e.push('호칭');
  if (!NAME.test(p.given_name ?? '')) e.push('이름(영문)');
  if (!NAME.test(p.family_name ?? '')) e.push('성(영문)');
  if (!DATE.test(p.born_on ?? '')) e.push('생년월일');
  if (!['m', 'f'].includes(p.gender)) e.push('성별');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email ?? '')) e.push('이메일');
  if (!/^\+[1-9]\d{7,14}$/.test(p.phone_number ?? '')) e.push('전화번호(+82로 시작)');
  return e;
}
