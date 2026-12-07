// 국토교통부 실거래가 공개 API (공공데이터포털) 호출과 응답 정규화.
// 서버 전용: 서비스 키는 이 모듈 밖(브라우저)으로 나가지 않는다.

export const ENDPOINTS = {
  apt: 'https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade',
  offi: 'https://apis.data.go.kr/1613000/RTMSDataSvcOffiTrade/getRTMSDataSvcOffiTrade',
  rh: 'https://apis.data.go.kr/1613000/RTMSDataSvcRHTrade/getRTMSDataSvcRHTrade',
};

export const TYPE_LABEL = { apt: '아파트', offi: '오피스텔', rh: '연립·다세대' };

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e] ?? m,
  );

/** XML 응답에서 헤더와 <item> 목록을 꺼낸다. 오류 응답이면 Error를 던진다. */
export function parseResponse(xml) {
  const tag = (name, src = xml) => {
    const m = src.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
    return m ? decode(m[1].trim()) : null;
  };
  // 인증 실패 등은 OpenAPI_ServiceResponse 형식으로 온다.
  const authMsg = tag('returnAuthMsg');
  if (authMsg) throw new Error(`공공데이터포털 오류: ${authMsg} (${tag('returnReasonCode') ?? '코드 없음'})`);
  const code = tag('resultCode');
  if (code && !/^0+$/.test(code)) throw new Error(`공공데이터포털 오류: ${tag('resultMsg') ?? '알 수 없음'} (${code})`);
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const obj = {};
    for (const f of m[1].matchAll(/<([A-Za-z가-힣_0-9]+)>([\s\S]*?)<\/\1>/g)) obj[f[1]] = decode(f[2].trim());
    items.push(obj);
  }
  return { totalCount: Number(tag('totalCount') ?? items.length), items };
}

const pick = (o, ...keys) => {
  for (const k of keys) if (o[k] != null && o[k] !== '') return o[k];
  return null;
};
const num = (v) => (v == null ? null : Number(String(v).replace(/,/g, '').trim()));

/** 한 건을 앱에서 쓰는 형태로 바꾼다. 해제(취소)된 거래면 null. 구버전 한글 태그도 지원. */
export function normalize(type, it, lawd, guName) {
  if (String(pick(it, 'cdealType', '해제여부') ?? '').trim() === 'O') return null;
  const name = pick(it, 'aptNm', 'offiNm', 'mhouseNm', '아파트', '단지', '연립다세대') ?? '(이름 없음)';
  const dong = (pick(it, 'umdNm', '법정동') ?? '').trim();
  const jibun = (pick(it, 'jibun', '지번') ?? '').trim();
  const price = num(pick(it, 'dealAmount', '거래금액'));
  const y = num(pick(it, 'dealYear', '년')), mo = num(pick(it, 'dealMonth', '월')), d = num(pick(it, 'dealDay', '일'));
  if (!price || !y || !mo) return null;
  const date = `${y}-${String(mo).padStart(2, '0')}-${String(d || 1).padStart(2, '0')}`;
  const area = num(pick(it, 'excluUseAr', '전용면적'));
  const floor = num(pick(it, 'floor', '층'));
  const built = num(pick(it, 'buildYear', '건축년도'));
  const complexKey = [type, lawd, dong, jibun, name].join('|');
  return {
    id: `${complexKey}|${date}|${price}|${area}|${floor}`,
    complexKey,
    type,
    name,
    lawd,
    gu: guName,
    dong,
    jibun,
    price, // 만원
    area, // 전용면적 ㎡
    floor,
    built,
    date,
    houseType: pick(it, 'houseType', '주택유형'),
    dealKind: pick(it, 'dealingGbn', '거래유형'),
  };
}

/** 'YYYYMM' 목록: 이번 달 포함 최근 n개월 */
export function recentMonths(n, now = new Date()) {
  const out = [];
  const d = new Date(now.getFullYear(), now.getMonth(), 1);
  for (let i = 0; i < n; i++) {
    out.push(`${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`);
    d.setMonth(d.getMonth() - 1);
  }
  return out;
}

export async function fetchMonth({ type, lawd, ym, serviceKey, fetchImpl = fetch }) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const url = `${ENDPOINTS[type]}?serviceKey=${encodeURIComponent(serviceKey)}&LAWD_CD=${lawd}&DEAL_YMD=${ym}&pageNo=${page}&numOfRows=1000`;
    const res = await fetchImpl(url);
    const text = await res.text();
    if (!res.ok && !text.includes('<')) throw new Error(`공공데이터포털 HTTP ${res.status}`);
    const { totalCount, items } = parseResponse(text);
    all.push(...items);
    if (items.length === 0 || all.length >= totalCount) break;
  }
  return all;
}
