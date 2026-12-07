import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResponse, normalize, recentMonths, fetchMonth } from '../lib/molit.mjs';

// 형식 확인용으로 직접 만든 응답 예시(실제 거래 아님)
const XML = `<?xml version="1.0" encoding="UTF-8"?><response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header><body><items>
<item><aptNm>테스트 1단지</aptNm><buildYear>2005</buildYear><cdealType> </cdealType><dealAmount>    98,500</dealAmount><dealDay>7</dealDay><dealMonth>10</dealMonth><dealYear>2026</dealYear><excluUseAr>84.97</excluUseAr><floor>12</floor><jibun>123-4</jibun><umdNm>테스트동</umdNm></item>
<item><aptNm>취소 &amp; 단지</aptNm><cdealType>O</cdealType><dealAmount>50,000</dealAmount><dealDay>1</dealDay><dealMonth>10</dealMonth><dealYear>2026</dealYear><umdNm>테스트동</umdNm></item>
</items><numOfRows>1000</numOfRows><pageNo>1</pageNo><totalCount>2</totalCount></body></response>`;

test('parses items and total', () => {
  const r = parseResponse(XML);
  assert.equal(r.totalCount, 2);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[1].aptNm, '취소 & 단지');
});

test('normalizes price, date, area and drops cancelled deals', () => {
  const [a, b] = parseResponse(XML).items;
  const t = normalize('apt', a, '11680', '강남구');
  assert.equal(t.price, 98500);
  assert.equal(t.date, '2026-10-07');
  assert.equal(t.area, 84.97);
  assert.equal(t.floor, 12);
  assert.equal(t.complexKey, 'apt|11680|테스트동|123-4|테스트 1단지');
  assert.equal(normalize('apt', b, '11680', '강남구'), null);
});

test('supports legacy Korean tags', () => {
  const t = normalize('apt', { 아파트: '옛 단지', 법정동: ' 가동', 지번: '1', 거래금액: '1,000', 년: '2020', 월: '1', 일: '2' }, '11110', '종로구');
  assert.equal(t.name, '옛 단지');
  assert.equal(t.dong, '가동');
  assert.equal(t.date, '2020-01-02');
});

test('throws on auth errors', () => {
  const err = '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>';
  assert.throws(() => parseResponse(err), /SERVICE_KEY_IS_NOT_REGISTERED_ERROR/);
  assert.throws(() => parseResponse('<response><header><resultCode>03</resultCode><resultMsg>NO DATA</resultMsg></header></response>'), /NO DATA/);
});

test('recentMonths counts back across years', () => {
  assert.deepEqual(recentMonths(3, new Date(2026, 0, 15)), ['202601', '202512', '202511']);
});

test('fetchMonth pages until totalCount and encodes the key', async () => {
  const urls = [];
  const page = (n, total) => `<response><header><resultCode>000</resultCode></header><body><items>${Array.from({ length: n }, () => '<item><aptNm>a</aptNm></item>').join('')}</items><totalCount>${total}</totalCount></body></response>`;
  const fake = async (u) => { urls.push(u); return { ok: true, text: async () => (urls.length === 1 ? page(1000, 1500) : page(500, 1500)) }; };
  const items = await fetchMonth({ type: 'apt', lawd: '11680', ym: '202610', serviceKey: 'a+b/c==', fetchImpl: fake });
  assert.equal(items.length, 1500);
  assert.equal(urls.length, 2);
  assert.match(urls[0], /serviceKey=a%2Bb%2Fc%3D%3D&LAWD_CD=11680&DEAL_YMD=202610&pageNo=1/);
});
