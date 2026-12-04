// DEMO=1 전용 가짜 Duffel. 항공사·편명·가격은 모두 가상이며, 실제로 아무것도 예매하지 않는다.
export const PLACES = [
  ['ICN', '인천국제공항', '서울'], ['GMP', '김포국제공항', '서울'], ['NRT', '나리타국제공항', '도쿄'], ['HND', '하네다공항', '도쿄'],
  ['KIX', '간사이국제공항', '오사카'], ['FUK', '후쿠오카공항', '후쿠오카'], ['CTS', '신치토세공항', '삿포로'], ['OKA', '나하공항', '오키나와'],
  ['TPE', '타오위안국제공항', '타이베이'], ['HKG', '홍콩국제공항', '홍콩'], ['BKK', '수완나품국제공항', '방콕'], ['SGN', '떤선녓국제공항', '호찌민'],
  ['HAN', '노이바이국제공항', '하노이'], ['DAD', '다낭국제공항', '다낭'], ['CEB', '막탄세부국제공항', '세부'], ['SIN', '창이공항', '싱가포르'],
  ['GUM', '괌국제공항', '괌'], ['LAX', '로스앤젤레스국제공항', 'LA'], ['JFK', '존 F. 케네디국제공항', '뉴욕'], ['CDG', '샤를 드골공항', '파리'],
  ['LHR', '히스로공항', '런던'], ['FCO', '피우미치노공항', '로마'], ['SYD', '시드니공항', '시드니'], ['PEK', '서우두국제공항', '베이징'],
].map(([iata_code, name, city_name]) => ({ type: 'airport', iata_code, name, city_name }));

const BASE = { NRT: 320000, HND: 360000, KIX: 280000, FUK: 230000, CTS: 340000, OKA: 300000, TPE: 330000, HKG: 380000, BKK: 450000, SGN: 400000, HAN: 390000, DAD: 420000, CEB: 430000, SIN: 520000, GUM: 480000, LAX: 1350000, JFK: 1500000, CDG: 1300000, LHR: 1350000, FCO: 1250000, SYD: 1100000, PEK: 300000 };

export function makeDemoDuffel({ now = () => Date.now() } = {}) {
  const offers = new Map();
  let tick = 0, seq = 0;
  const route = (o, d) => BASE[d] ?? BASE[o] ?? 500000;
  return async function duffel(path, { method = 'GET', body } = {}) {
    if (path.startsWith('/places/suggestions')) {
      const q = decodeURIComponent(path.split('query=')[1] ?? '').toLowerCase();
      return PLACES.filter((p) => [p.iata_code, p.name, p.city_name].some((s) => s.toLowerCase().includes(q)));
    }
    if (path.startsWith('/air/offer_requests') && method === 'POST') {
      tick++;
      const [out, back] = body.slices;
      const pax = body.passengers.length;
      const mult = { economy: 1, premium_economy: 1.7, business: 3.2, first: 5 }[body.cabin_class] ?? 1;
      const list = [];
      for (let i = 0; i < 4; i++) {
        // 확인할 때마다 가격이 조금씩 오르내린다(가상).
        const wave = 1 + 0.12 * Math.sin(tick * 1.3 + i) - 0.04 * i + 0.03 * ((tick * 7 + i * 3) % 5 - 2);
        const each = Math.round((route(out.origin, out.destination) * mult * wave * (back ? 1.8 : 1)) / 100) * 100;
        const stops = Math.min(i % 2, body.max_connections ?? 1);
        const id = `off_demo_${++seq}`;
        const seg = (o, d, date, h) => ({ origin: { iata_code: o }, destination: { iata_code: d }, departing_at: `${date}T${String(8 + h).padStart(2, '0')}:10:00`, arriving_at: `${date}T${String(11 + h + stops * 2).padStart(2, '0')}:40:00`, marketing_carrier: { iata_code: 'ZZ', name: ['가상항공', '데모에어', '샘플항공', '테스트젯'][i] }, marketing_carrier_flight_number: String(100 + i * 7 + (seq % 5)) });
        const o = {
          id, total_amount: String(each * pax), total_currency: 'KRW', expires_at: new Date(now() + 20 * 60_000).toISOString(),
          slices: [out, back].filter(Boolean).map((s, k) => ({ origin: { iata_code: s.origin }, destination: { iata_code: s.destination }, duration: `PT${3 + stops * 2}H30M`, segments: [seg(s.origin, s.destination, s.departure_date, i + k)] })),
          conditions: { refund_before_departure: { allowed: i % 2 === 0 }, change_before_departure: { allowed: true } },
          passengers: body.passengers.map((_, k) => ({ id: `pas_demo_${seq}_${k}` })),
        };
        offers.set(id, o); list.push(o);
      }
      return { offers: list };
    }
    const m = path.match(/^\/air\/offers\/([^?]+)/);
    if (m) {
      const o = offers.get(decodeURIComponent(m[1]));
      if (!o || Date.parse(o.expires_at) < now()) { const e = new Error('Offer expired'); e.status = 404; throw e; }
      return o;
    }
    if (path === '/air/orders' && method === 'POST') {
      return { id: `ord_demo_${++seq}`, booking_reference: `DEMO${String(seq).padStart(2, '0')}` };
    }
    throw new Error(`demo: ${method} ${path} 미지원`);
  };
}
