'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n, cur) => (n == null ? '-' : `${Number(n).toLocaleString('ko-KR', { maximumFractionDigits: cur === 'KRW' ? 0 : 2 })} ${cur === 'KRW' ? '원' : esc(cur)}`);
const when = (iso) => (iso ? new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
const hm = (iso) => (iso ? iso.slice(11, 16) : '');
const dur = (d) => (d ? d.replace(/^P(\d+D)?T?/, '').replace('H', '시간 ').replace('M', '분').trim() : '');
const CABIN = { economy: '일반석', premium_economy: '프리미엄 일반석', business: '비즈니스', first: '일등석' };
const MODE = { demo: ['데모 · 가상 항공편', 'demo'], test: ['테스트 모드 · 가상 결제', 'test'], live: ['실거래 모드', 'live'], none: ['토큰 없음', 'none'] };

const S = { cfg: {}, watches: [], selected: new URLSearchParams(location.search).get('w') };

async function api(path, opts = {}) {
  const res = await fetch(path, opts.body ? { method: 'POST', headers: { 'content-type': 'application/json' }, ...opts, body: JSON.stringify(opts.body) } : opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `오류 (${res.status})`);
  return data;
}

/* ---------- 목록 ---------- */
async function loadWatches() {
  S.watches = (await api('/api/watches')).items;
  const ul = $('#watches');
  if (!S.watches.length) { ul.innerHTML = '<li class="empty">아직 추적 중인 노선이 없어요. 「노선 추가」로 시작하세요.</li>'; return; }
  ul.innerHTML = S.watches.map((w) => {
    const hit = w.latest && w.target_price != null && w.latest.amount <= w.target_price;
    return `<li><button type="button" data-id="${w.id}" aria-current="${S.selected === w.id}">
      <span class="route">${esc(w.origin)} → ${esc(w.destination)}${hit ? '<span class="tag">목표가 도달</span>' : ''}</span>
      <span class="price num ${hit ? 'hit' : ''}">${w.latest ? money(w.latest.amount, w.latest.currency) : '확인 중…'}</span>
      <span class="meta">${w.depart_date}${w.return_date ? ` ~ ${w.return_date}` : ' 편도'} · 성인 ${w.adults} · ${CABIN[w.cabin_class]}</span>
      <span class="meta num">${w.target_price ? `목표 ${money(w.target_price, w.latest?.currency ?? 'KRW')}` : ''}</span>
    </button></li>`;
  }).join('');
}
$('#watches').addEventListener('click', (e) => { const b = e.target.closest('button[data-id]'); if (b) select(b.dataset.id); });

async function loadBookings() {
  const { items } = await api('/api/bookings');
  const label = { confirmed: '예매 완료', failed: '실패', pending: '진행 중' };
  $('#bookings').innerHTML = items.length ? items.map((b) => `<li>
    <span><b>${esc(b.offer?.slices?.map((s) => `${s.origin}→${s.destination}`).join(', ') ?? '')}</b> ${b.booking_reference ? `· 예약번호 <b>${esc(b.booking_reference)}</b>` : ''}</span>
    <span class="st ${b.status}">${label[b.status] ?? b.status}</span>
    <span class="meta">${when(b.created_at)} · ${b.mode === 'live' ? '실거래' : '가상'}${b.error ? ` · ${esc(b.error)}` : ''}</span>
    <span class="meta num">${money(b.amount, b.currency)}</span></li>`).join('') : '<li class="empty">아직 예매한 항공편이 없어요.</li>';
}

/* ---------- 상세 ---------- */
function chart(w, snaps) {
  const pts = snaps.slice().reverse();
  if (pts.length < 2) return '<p class="empty">가격을 두 번 이상 확인하면 변화 그래프가 그려져요.</p>';
  const W = 640, H = 220, P = { l: 70, r: 12, t: 12, b: 26 };
  const xs = pts.map((s) => Date.parse(s.checked_at)), ys = pts.map((s) => s.amount);
  const vals = [...ys, ...(w.target_price ? [w.target_price] : [])];
  const lo = Math.min(...vals) * 0.97, hi = Math.max(...vals) * 1.03;
  // 확인 순서대로 같은 간격으로 놓는다(확인 간격이 들쭉날쭉해도 읽기 쉽게).
  const x = (_, i) => P.l + (i / (pts.length - 1)) * (W - P.l - P.r);
  const y = (v) => H - P.b - ((v - lo) / (hi - lo || 1)) * (H - P.t - P.b);
  const cur = pts[0].currency;
  const fmt = (v) => (cur === 'KRW' ? `${Math.round(v / 1000).toLocaleString('ko-KR')}천` : Math.round(v).toLocaleString('ko-KR'));
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="최저가 변화 그래프">
    ${[lo, (lo + hi) / 2, hi].map((v) => `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${P.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`).join('')}
    ${w.target_price ? `<line class="target" x1="${P.l}" x2="${W - P.r}" y1="${y(w.target_price)}" y2="${y(w.target_price)}"/><text x="${W - P.r}" y="${y(w.target_price) - 5}" text-anchor="end" style="fill:var(--good)">목표가</text>` : ''}
    <polyline class="line" points="${pts.map((s, i) => `${x(0, i).toFixed(1)},${y(ys[i]).toFixed(1)}`).join(' ')}"/>
    ${pts.map((s, i) => `<circle cx="${x(0, i).toFixed(1)}" cy="${y(ys[i]).toFixed(1)}" r="3.5"><title>${when(s.checked_at)} ${money(s.amount, s.currency)}</title></circle>`).join('')}
    <text x="${P.l}" y="${H - 6}">${when(pts[0].checked_at)}</text><text x="${W - P.r}" y="${H - 6}" text-anchor="end">${when(pts.at(-1).checked_at)}</text>
  </svg>`;
}
function legs(offer) {
  return offer.slices.map((s, i) => `<div class="leg"><span class="meta">${offer.slices.length > 1 ? (i ? '오는 편' : '가는 편') : '편도'}</span>
    <span><b>${esc(s.origin)} ${hm(s.departing_at)}</b> → <b>${esc(s.destination)} ${hm(s.arriving_at)}</b><br><span class="meta">${esc(s.departing_at.slice(0, 10))} · ${esc(s.flights.join(', '))} · ${s.stops ? `경유 ${s.stops}회` : '직항'}</span></span>
    <span class="meta">${dur(s.duration)}</span></div>`).join('');
}

async function select(id) {
  S.selected = id;
  history.replaceState(null, '', id ? `?w=${id}` : './');
  document.querySelectorAll('#watches button').forEach((b) => b.setAttribute('aria-current', b.dataset.id === id));
  if (!id) return;
  const { item: w, snapshots } = await api(`/api/watches/${id}`);
  const last = snapshots[0];
  $('#detail').innerHTML = `
    <div class="detail-head">
      <div><h2>${esc(w.origin)} → ${esc(w.destination)}</h2>
      <div class="meta">${w.depart_date}${w.return_date ? ` ~ ${w.return_date} 왕복` : ' 편도'} · 성인 ${w.adults} · ${CABIN[w.cabin_class]} · ${['직항만', '경유 1회까지', '경유 2회까지'][w.max_connections]}</div></div>
      <div class="btns"><button type="button" id="checkNow">지금 확인</button><button type="button" id="del">삭제</button></div>
    </div>
    <div class="facts">
      <div><small>지금 최저가</small><b class="num">${last ? money(last.amount, last.currency) : '-'}</b></div>
      <div><small>추적 중 최저</small><b class="num">${w.lowest != null ? money(w.lowest, last?.currency ?? 'KRW') : '-'}</b></div>
      <div><small>목표가</small><b class="num">${w.target_price ? money(w.target_price, last?.currency ?? 'KRW') : '없음'}</b></div>
      <div><small>마지막 확인</small><b>${when(w.last_checked_at)}</b></div>
    </div>
    ${chart(w, snapshots)}
    ${last ? `<div class="offer"><div class="meta">지금 최저가 항공편 · ${esc(last.offer.carriers)}</div>${legs(last.offer)}
      <div class="btns" style="justify-content:flex-end"><button type="button" class="primary" id="reviewBtn">이 가격으로 예매 검토</button></div></div>` : '<p class="empty">아직 가격을 확인하지 못했어요. 「지금 확인」을 눌러 보세요.</p>'}
    <p class="meta">서버가 켜져 있는 동안 ${S.cfg.checkMinutes}분마다 자동으로 확인해요. 예매는 자동으로 하지 않아요. 「예매 검토」에서 금액을 확인하고 직접 승인해야만 진행돼요.</p>
    <h3>확인 기록</h3>
    <div class="table-wrap"><table><thead><tr><th>확인 시각</th><th>항공사</th><th class="r">최저가</th></tr></thead><tbody>
      ${snapshots.map((s) => `<tr><td>${when(s.checked_at)}</td><td>${esc(s.offer.carriers)}</td><td class="r num">${money(s.amount, s.currency)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">기록 없음</td></tr>'}
    </tbody></table></div>`;
  $('#checkNow').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = '확인 중…';
    try { const r = await api(`/api/watches/${id}/check`, { body: {} }); toast(r.message); } catch (err) { toast(err.message, true); }
    await refresh();
  };
  $('#del').onclick = async () => {
    if (!confirm(`${w.origin} → ${w.destination} 추적을 삭제할까요?`)) return;
    await fetch(`/api/watches/${id}`, { method: 'DELETE' });
    S.selected = null; $('#detail').innerHTML = '<p class="empty">추적을 삭제했어요.</p>'; history.replaceState(null, '', './'); loadWatches();
  };
  const rb = $('#reviewBtn');
  if (rb) rb.onclick = () => review(w, last.offer.id);
}

/* ---------- 예매 검토(승인) ---------- */
function paxFields(i) {
  return `<fieldset><legend>승객 ${i + 1} (여권과 같은 영문)</legend><div class="grid2">
    <label>호칭<select name="title"><option value="mr">MR</option><option value="ms">MS</option><option value="mrs">MRS</option><option value="miss">MISS</option></select></label>
    <label>성별<select name="gender"><option value="m">남</option><option value="f">여</option></select></label>
    <label>성(영문)<input name="family_name" autocomplete="family-name" placeholder="HONG" required></label>
    <label>이름(영문)<input name="given_name" autocomplete="given-name" placeholder="GILDONG" required></label>
    <label>생년월일<input name="born_on" type="date" required></label>
    <label>전화번호<input name="phone_number" type="tel" placeholder="+821012345678" required></label>
    <label style="grid-column:1/-1">이메일<input name="email" type="email" autocomplete="email" required></label>
  </div></fieldset>`;
}

async function review(w, offerId) {
  const box = $('#review'), dlg = $('#reviewDlg');
  box.innerHTML = '<h2 id="reviewTitle">예매 검토</h2><p class="meta">항공편을 다시 조회하는 중…</p>';
  dlg.showModal();
  let r;
  try { r = await api(`/api/watches/${w.id}/review`, { body: { offerId } }); } catch (e) { r = { ok: false, message: e.message }; }
  if (!r.ok) { box.innerHTML = `<h2 id="reviewTitle">예매 검토</h2><div class="badbox">${esc(r.message)}</div><div class="actions"><button type="button" data-close>닫기</button></div>`; return; }
  const o = r.offer, virtual = S.cfg.mode !== 'live';
  box.innerHTML = `<form id="bookForm" novalidate>
    <h2 id="reviewTitle">예매 검토</h2>
    ${r.priceChanged ? '<div class="warnbox">아까 본 항공편이 만료돼서 지금 최저가로 다시 불러왔어요. 금액을 다시 확인해 주세요.</div>' : ''}
    ${virtual ? `<div class="okbox">${S.cfg.mode === 'demo' ? '데모 모드예요. 가상 항공편이라 실제로 예매되지 않고 돈도 나가지 않아요.' : '테스트 모드예요. Duffel 가상 항공편이라 실제 결제가 일어나지 않아요.'}</div>` : '<div class="badbox"><b>실거래 모드예요.</b> 승인하면 실제 항공권이 발권되고 Duffel 잔액에서 금액이 결제돼요.</div>'}
    <div class="offer" style="margin-top:12px"><div class="meta">${esc(o.carriers)} · 환불 ${o.refundable == null ? '정보 없음' : o.refundable ? '가능' : '불가'} · 변경 ${o.changeable == null ? '정보 없음' : o.changeable ? '가능' : '불가'}</div>
      ${legs(o)}
      <div class="leg"><span class="meta">총액</span><span class="total num">${money(o.total_amount, o.total_currency)}</span><span class="meta">성인 ${r.adults}</span></div>
      <div class="meta">이 금액 승인은 ${when(r.approvalExpiresAt)}까지 유효해요. 그 사이 가격이 바뀌면 예매하지 않아요.</div>
    </div>
    ${Array.from({ length: r.adults }, (_, i) => paxFields(i)).join('')}
    <label class="agree"><input type="checkbox" id="agree"><span>위 항공편을 <b>${money(o.total_amount, o.total_currency)}</b>에 예매하는 것에 동의해요.</span></label>
    <p class="form-err" id="bookErr" role="alert"></p>
    <div class="actions"><button type="button" data-close>취소</button><button type="submit" class="primary" id="bookBtn" disabled>승인하고 예매</button></div>
  </form>`;
  $('#agree').onchange = (e) => { $('#bookBtn').disabled = !e.target.checked; };
  $('#bookForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#bookBtn'); btn.disabled = true; btn.textContent = '예매 중…';
    const passengers = [...e.target.querySelectorAll('fieldset')].map((f) => Object.fromEntries([...f.querySelectorAll('input,select')].map((i) => [i.name, i.name.endsWith('_name') ? i.value.trim().toUpperCase() : i.value.trim()])));
    let res;
    try { res = await api('/api/book', { body: { approvalToken: r.approvalToken, offerId: o.id, amount: o.total_amount, currency: o.total_currency, passengers, confirm: $('#agree').checked } }); } catch (err) { res = { status: 'error', message: err.message }; }
    if (res.status === 'confirmed') {
      box.innerHTML = `<h2 id="reviewTitle">예매 완료</h2><div class="okbox">예약번호 <b>${esc(res.bookingReference)}</b>${res.mode === 'live' ? '' : ' (가상 예매)'}</div><div class="actions"><button type="button" class="primary" data-close>확인</button></div>`;
      loadBookings();
    } else if (res.status === 'price_changed') {
      box.innerHTML = `<h2 id="reviewTitle">예매하지 않았어요</h2><div class="warnbox">${esc(res.message)}</div><div class="actions"><button type="button" data-close>닫기</button><button type="button" class="primary" id="again">다시 검토</button></div>`;
      $('#again').onclick = () => review(w, null);
    } else {
      $('#bookErr').textContent = res.message;
      if (/승인|만료/.test(res.message)) { btn.textContent = '다시 검토 필요'; } else { btn.disabled = !$('#agree').checked; btn.textContent = '승인하고 예매'; }
    }
  };
}
$('#reviewDlg').addEventListener('click', (e) => { if (e.target.matches('[data-close]')) $('#reviewDlg').close(); });

/* ---------- 노선 추가 ---------- */
const addDlg = $('#addDlg'), form = $('#addForm');
$('#addBtn').onclick = () => {
  const d = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  form.depart_date.min = new Date().toISOString().slice(0, 10);
  if (!form.depart_date.value) form.depart_date.value = d;
  $('#addErr').textContent = '';
  addDlg.showModal(); form.destination.focus();
};
$('#addCancel').onclick = () => addDlg.close();
let pTimer;
form.addEventListener('input', (e) => {
  if (!e.target.classList.contains('iata')) return;
  clearTimeout(pTimer);
  const q = e.target.value.trim();
  if (q.length < 2) return;
  pTimer = setTimeout(async () => {
    try {
      const { items } = await api(`/api/places?q=${encodeURIComponent(q)}`);
      $('#placeList').innerHTML = items.map((p) => `<option value="${esc(p.iata)}">${esc(p.city)} · ${esc(p.name)}</option>`).join('');
    } catch { /* 자동완성 실패는 무시: 코드 직접 입력 가능 */ }
  }, 250);
});
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  try {
    const { item } = await api('/api/watches', { body: { ...f, adults: Number(f.adults), max_connections: Number(f.max_connections), drop_alert_percent: Number(f.drop_alert_percent) } });
    addDlg.close(); form.reset(); form.origin.value = 'ICN';
    S.selected = item.id;
    await loadWatches(); select(item.id);
    setTimeout(refresh, 2500);
  } catch (err) { $('#addErr').textContent = err.message; }
});

/* ---------- 알림 ---------- */
async function loadAlerts() {
  const { items } = await api('/api/alerts');
  const unread = items.filter((a) => !a.read).length;
  $('#unread').hidden = !unread; $('#unread').textContent = unread;
  $('#alerts').innerHTML = items.length ? items.map((a) => `<li class="${a.read ? '' : 'new'}">${esc(a.message)}<time>${when(a.created_at)}</time></li>`).join('') : '<li class="empty">알림이 없어요. 목표가 이하로 내려가거나 직전보다 크게 내리면 여기에 떠요.</li>';
  return unread;
}
$('#bell').onclick = async () => { await loadAlerts(); $('#alertDlg').showModal(); api('/api/alerts/read', { body: {} }).then(loadAlerts); };
$('#alertClose').onclick = () => $('#alertDlg').close();

function toast(msg, bad) {
  const n = $('#notice'); n.textContent = msg; n.hidden = false; n.style.background = bad ? 'var(--bad-soft)' : ''; n.style.color = bad ? 'var(--bad)' : '';
  clearTimeout(toast.t); toast.t = setTimeout(() => { n.hidden = !S.setupNotice; if (S.setupNotice) setupNotice(); }, 4000);
}
function setupNotice() {
  const n = $('#notice'); n.style.background = ''; n.style.color = '';
  n.innerHTML = S.setupNotice; n.hidden = false;
}

async function refresh() {
  await Promise.all([loadWatches(), loadBookings(), loadAlerts()]);
  if (S.selected && !document.querySelector('dialog[open]')) select(S.selected);
}

(async function start() {
  S.cfg = await api('/api/config');
  const [label, cls] = MODE[S.cfg.mode];
  $('#mode').textContent = label; $('#mode').className = `mode ${cls}`;
  if (S.cfg.mode === 'none') S.setupNotice = 'Duffel 토큰이 없어요. Duffel에서 무료 테스트 토큰을 받아 <code>DUFFEL_ACCESS_TOKEN=duffel_test_… npm start</code>로 실행하거나, 토큰 없이 보려면 <code>npm run demo</code>로 실행하세요.';
  if (S.cfg.mode === 'demo') S.setupNotice = '데모 모드예요. 항공사·편명·가격은 모두 가상이고 실제로 예매되지 않아요.';
  if (S.cfg.mode === 'live' && !S.cfg.liveBooking) S.setupNotice = '실거래 토큰으로 가격만 추적해요. 예매는 꺼져 있어요(BOOKING_LIVE_ENABLED=true일 때만 가능).';
  if (S.setupNotice) setupNotice();
  await refresh();
  setInterval(refresh, 60_000); // 서버가 자동 확인한 결과를 1분마다 반영
})();
