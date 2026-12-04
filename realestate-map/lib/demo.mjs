// DEMO=1 전용 가상 데이터. 실제 단지·거래가 아니며 화면 확인용이다.
const NAMES = ['가람마을', '한빛', '푸른숲', '새솔', '늘봄', '다온', '해든', '미리내', '청솔', '라온', '마루', '별빛'];
const SUFFIX = { apt: ['1단지', '2단지', '파크', '힐스', '리버뷰'], offi: ['오피스텔', '스테이', '타워'], rh: ['빌라', '하우스', '맨션'] };
const AREAS = { apt: [59, 74, 84, 114], offi: [24, 33, 45], rh: [38, 49, 59] };
const BASE = { apt: 13000, offi: 6000, rh: 6500 }; // ㎡당 만원 근사(가상)

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export function demoTrades(region, types, yms) {
  const items = [];
  for (const type of types) {
    const r = rng(Number(region.code) * 31 + type.length * 7);
    const count = type === 'apt' ? 18 : 8;
    for (let c = 0; c < count; c++) {
      const name = `${NAMES[Math.floor(r() * NAMES.length)]} ${SUFFIX[type][Math.floor(r() * SUFFIX[type].length)]}`;
      const dong = `데모${1 + Math.floor(r() * 4)}동`;
      const jibun = String(100 + Math.floor(r() * 800));
      const lat = region.lat + (r() - 0.5) * 0.03;
      const lng = region.lng + (r() - 0.5) * 0.04;
      const built = 1990 + Math.floor(r() * 34);
      const level = 0.7 + r() * 0.9;
      const complexKey = [type, region.code, dong, jibun, name].join('|');
      for (const ym of yms) {
        const n = Math.floor(r() * (type === 'apt' ? 4 : 2));
        for (let k = 0; k < n; k++) {
          const area = AREAS[type][Math.floor(r() * AREAS[type].length)] + Math.round(r() * 30) / 10;
          const price = Math.round((BASE[type] * level * area * (0.92 + r() * 0.16)) / 100) * 100 / 10;
          const date = `${ym.slice(0, 4)}-${ym.slice(4)}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`;
          const floor = 1 + Math.floor(r() * (type === 'apt' ? 25 : 10));
          items.push({ id: `${complexKey}|${date}|${price}|${area}|${floor}|${k}`, complexKey, type, name, lawd: region.code, gu: region.name, dong, jibun, price: Math.round(price), area, floor, built, date, lat, lng, precision: 'demo' });
        }
      }
    }
  }
  return items;
}
