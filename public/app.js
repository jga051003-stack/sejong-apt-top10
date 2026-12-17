const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = { period: 'month', dong: '', type: 'sale', sort: 'price', radius: 500, id: null, area: 0, group: '' };
const TYPE = { sale: '매매', jeonse: '전세', wolse: '월세' };
let topSeq = 0, aptSeq = 0, comSeq = 0, apt = null, commerce = null;

function money(man) {
  const eok = Math.floor(man / 10000), rest = man % 10000;
  if (!eok) return man.toLocaleString() + '만';
  return `${eok}억${rest ? ' ' + rest.toLocaleString() : ''}`;
}
const priceText = r => r.type === 'wolse' ? `${money(r.price)} / ${r.monthly.toLocaleString()}만` : money(r.price);
const meters = m => m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;
const walk = m => m <= 2000 ? ` · 도보 ${Math.max(1, Math.round(m * 1.3 / 67))}분` : '';

async function get(url) {
  if (window.STATIC_API) return window.STATIC_API(url); // 공개판(GitHub Pages)
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}

/* ---------- 지도 ---------- */
const map = L.map('map', { scrollWheelZoom: false }).setView([36.4802, 127.2618], 14);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, crossOrigin: true, attribution: '© OpenStreetMap' }).addTo(map);
const aptLayer = L.layerGroup().addTo(map), ringLayer = L.layerGroup().addTo(map), poiLayer = L.layerGroup().addTo(map);

function showApt(d) {
  const { lat, lng, accuracy } = d.coord;
  aptLayer.clearLayers(); poiLayer.clearLayers();
  L.marker([lat, lng]).addTo(aptLayer).bindPopup(`<b>${esc(d.base.name)}</b><br>${esc(d.base.road || d.base.dong + ' ' + d.base.jibun)}`).openPopup();
  map.invalidateSize();
  map.setView([lat, lng], 16);
  $('#mapTitle').textContent = d.base.name;
  $('#mapNote').textContent = accuracy.includes('일치') ? '' : `위치: ${accuracy}`;
  const q = encodeURIComponent('세종 ' + d.base.name);
  $('#mapLinks').innerHTML =
    `<a target="_blank" rel="noopener" href="https://map.naver.com/p/search/${q}">네이버 지도·로드뷰</a>
     <a target="_blank" rel="noopener" href="https://map.kakao.com/?q=${q}">카카오맵</a>
     <a target="_blank" rel="noopener" href="https://new.land.naver.com/search?sk=${q}">네이버 부동산</a>`;
}
function focusPlace(p) {
  poiLayer.clearLayers();
  L.circleMarker([p.lat, p.lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#eb6834', fillOpacity: 1 })
    .addTo(poiLayer).bindPopup(esc(p.name)).openPopup();
  map.fitBounds([[p.lat, p.lng], [apt.coord.lat, apt.coord.lng]], { padding: [50, 50], maxZoom: 17 });
  $('.mapcard').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ---------- TOP10 ---------- */
async function loadTop() {
  const seq = ++topSeq;
  const p = new URLSearchParams({ period: state.period, type: state.type, sort: state.sort, dong: state.dong });
  if (state.period === 'range') { p.set('from', $('#from').value); p.set('to', $('#to').value); }
  $('#list').innerHTML = '<li class="loading">실거래가를 불러오는 중…</li>';
  $('#summary').textContent = '';
  try {
    const d = await get('/api/top?' + p);
    if (seq !== topSeq) return;
    $('#dong').innerHTML = `<option value="">세종시 전체</option>` + d.dongs.map(x => `<option value="${esc(x.name)}">${esc(x.name)} (${x.n}개 단지)</option>`).join('');
    $('#dong').value = state.dong;
    const avg = d.type === 'wolse' ? `평균 보증금 ${money(d.avgPrice)} / 월 ${d.avgMonthly}만` : `평균 ${money(d.avgPrice)}`;
    $('#summary').innerHTML = `<b>${d.from === d.to ? d.to : d.from + ' ~ ' + d.to}</b> 계약 · ${esc(state.dong || '세종시 전체')} · ${TYPE[d.type]} ${d.total}건 (${d.apts}개 단지)${state.dong ? ` · ${esc(state.dong)} 전체 ${d.list.length}개 단지 표시` : ''}${d.total ? ' · ' + avg : ''}` +
      (state.period !== 'range' ? ' · 가장 최근 신고된 계약일 기준' : '');
    if (!d.list.length) { $('#list').innerHTML = '<li class="loading">이 기간에 신고된 거래가 없습니다. 다른 기간을 선택해 주세요.</li>'; return; }
    $('#list').innerHTML = d.list.map((r, i) => `<li><button data-id="${esc(r.id)}">
      <span class="rank">${i + 1}</span>
      <span style="min-width:0"><span class="nm">${esc(r.name)}</span>
      <span class="meta">${esc(r.dong)}${r.none ? ` · ${TYPE[state.type]} 거래 없음` : ` · ${r.area.toFixed(1)}㎡ · ${r.floor}층 · ${r.count ? `${r.date.slice(5)} · ${r.count}건` : `기간 외 최근 거래 ${r.date}`}`}</span></span>
      <span class="price">${r.none ? '-' : `${priceText(r)}<small>${r.type === 'wolse' ? '보증금 / 월세' : '3.3㎡당 ' + money(Math.round(r.price / r.area * 3.3058))}</small>`}</span>
    </button></li>`).join('');
    select(d.list[0].id);
  } catch (e) {
    if (seq === topSeq) $('#list').innerHTML = `<li class="loading">불러오지 못했습니다: ${esc(e.message)}</li>`;
  }
}

/* ---------- 동별 전체 아파트 ---------- */
let book = [];
async function loadAll() {
  try {
    const byId = new Map();
    for (const r of await get('/api/roster')) {
      const a = byId.get(r.id) || byId.set(r.id, { id: r.id, name: r.name, dong: r.dong.split(' ')[0] }).get(r.id);
      if (r.type === 'sale') a.sale = r;
    }
    book = [...byId.values()];
    renderAll();
  } catch (e) {
    $('#allBody').textContent = '불러오지 못했습니다: ' + e.message;
  }
}
function renderAll() {
  if (!book.length) return;
  const q = $('#aptq').value.trim();
  const list = book.filter(a => (!state.dong || a.dong === state.dong) && a.name.includes(q));
  const groups = {};
  list.forEach(a => (groups[a.dong] ||= []).push(a));
  const names = Object.keys(groups).sort((a, b) => /[읍면]$/.test(a) - /[읍면]$/.test(b) || a.localeCompare(b, 'ko'));
  $('#allNote').textContent = `${state.dong || '세종시 전체'} ${list.length}개 단지 · 누르면 상세정보 표시 · 금액은 최근 매매 실거래가`;
  $('#allBody').className = '';
  $('#allBody').innerHTML = names.map(d => `<div class="dongbox"><h3>${esc(d)} <span class="muted">${groups[d].length}개 단지</span></h3><div class="aptgrid">${
    groups[d].sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true })).map(a =>
      `<button data-apt="${esc(a.id)}" class="${a.id === state.id ? 'on' : ''}"><span>${esc(a.name)}</span><em>${a.sale ? money(a.sale.price) : '매매 없음'}</em></button>`).join('')}</div></div>`).join('')
    || '<p class="muted">검색 결과가 없습니다.</p>';
}

/* ---------- 상세 ---------- */
async function select(id) {
  const seq = ++aptSeq;
  state.id = id; state.area = 0; state.group = '';
  apt = null;
  document.querySelectorAll('#list button').forEach(b => b.classList.toggle('on', b.dataset.id === id));
  document.querySelectorAll('[data-apt]').forEach(b => b.classList.toggle('on', b.dataset.apt === id));
  for (const s of ['#detailBody', '#infra', '#commerce']) { $(s).className = 'loading'; $(s).textContent = '불러오는 중…'; }
  $('#chart').innerHTML = $('#history').innerHTML = $('#areas').innerHTML = '';
  try {
    const d = await get('/api/apt?id=' + encodeURIComponent(id));
    if (seq !== aptSeq) return;
    apt = d;
    showApt(d); renderDetail(d); renderHistory();
    loadNearby(seq); loadCommerce();
  } catch (e) {
    if (seq === aptSeq) for (const s of ['#detailBody', '#infra', '#commerce']) $(s).textContent = '불러오지 못했습니다: ' + e.message;
  }
}

function renderDetail(d) {
  const b = d.building || {}, base = d.base, k = d.kapt;
  const K = k.status === 'ok' ? { ...k.basic, ...k.detail } : {};
  const ymd = s => s && String(s).length === 8 ? `${String(s).slice(0, 4)}.${String(s).slice(4, 6)}.${String(s).slice(6)}` : '';
    const n = (v, unit) => v ? Number(v).toLocaleString() + unit : '자료 없음';
  const latest = t => d.history.find(r => r.type === t);
  const sale = latest('sale');
  const jeonse = sale && d.history.find(r => r.type === 'jeonse' && Math.abs(r.area - sale.area) < 1);
  const stats = [
    ['준공일(사용승인)', ymd(b.approval) || (base.build ? base.build + '년' : '자료 없음')],
    ['입주일', ymd(K.kaptUsedate) ? ymd(K.kaptUsedate) + ' 이후' : ymd(b.approval) ? ymd(b.approval) + ' 이후' : '자료 없음'],
    ['세대수', n(b.households || K.kaptdaCnt, '세대')],
    ['주차대수', b.parking ? `${b.parking.toLocaleString()}대${b.households ? ` (세대당 ${(b.parking / b.households).toFixed(2)})` : ''}` : '자료 없음'],
    ['관리비(세대당 월평균)', k.fee?.perHousehold ? `${k.fee.perHousehold.toLocaleString()}원` : ''],
    ['동수 / 최고층', b.dongs ? `${b.dongs}개동 / ${b.floors || '-'}층` : '자료 없음'],
    ['지하층', b.basement ? `지하 ${b.basement}층` : '자료 없음'],
    ['승강기', n(b.elevators, '대')],
    ['용적률 / 건폐율', b.far ? `${b.far}% / ${b.bcr}%` : '자료 없음'],
    ['대지면적', n(b.siteArea && Math.round(b.siteArea), '㎡')],
    ['연면적', n(b.totalArea && Math.round(b.totalArea), '㎡')],
    ['건물구조', b.structure || '자료 없음'],
    ['난방방식', K.codeHeatNm || ''],
    ['복도유형', K.codeHallNm || ''],
    ['시공사', K.kaptBcompany || ''],
    ['관리사무소', K.kaptTel || ''],
    ['최근 매매가', sale ? `${money(sale.price)} (${sale.area.toFixed(0)}㎡)` : '12개월 내 없음'],
    ['전세가율', sale && jeonse ? `${Math.round(jeonse.price / sale.price * 100)}% (같은 면적 최근 거래)` : '계산 불가'],
  ];
  const chips = a => a.map(x => `<span class="chip">${esc(x)}</span>`).join('');
  const split = s => String(s || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean);
  const community = [...new Set([...(b.community || []), ...split(K.welfareFacility)])];
  const areas = [...new Set(d.history.map(r => Math.floor(r.area)))].sort((x, y) => x - y);
  $('#detailName').textContent = `${base.name} · 세종특별자치시 ${base.dong} ${base.jibun}${base.road ? ' (' + base.road + ')' : ''}`;
  $('#detailBody').className = '';
  $('#detailBody').innerHTML = `
    <div class="stats">${stats.filter(([, v]) => v).map(([a, v]) => `<div class="stat"><span>${a}</span><b>${esc(v)}</b></div>`).join('')}</div>
    <div class="sub"><h3>커뮤니티·부대시설 <span class="muted">건축물대장 기준</span></h3>
      <div class="chips">${community.length ? chips(community) : '<span class="muted">대장에 기재된 부대시설 정보가 없습니다.</span>'}</div></div>
    <div class="sub"><h3>거래된 전용면적</h3><div class="chips">${chips(areas.map(a => `${a}㎡ (약 ${Math.round(a / 3.3058)}평)`))}</div></div>`;
}

/* ---------- 차트·거래표 ---------- */
function renderHistory() {
  const all = apt.history;
  const counts = {};
  all.forEach(r => counts[Math.floor(r.area)] = (counts[Math.floor(r.area)] || 0) + 1);
  const areas = Object.keys(counts).map(Number).sort((a, b) => a - b);
  if (!state.area) state.area = [...areas].sort((a, b) => counts[b] - counts[a])[0];
  $('#areas').innerHTML = areas.map(a => `<button class="chip ${a === state.area ? 'on' : ''}" data-area="${a}">${a}㎡</button>`).join('');
  const rows = all.filter(r => Math.floor(r.area) === state.area);
  drawChart(rows.filter(r => r.type !== 'wolse'));
  $('#history').innerHTML = `<div class="scroll"><table><thead><tr><th>계약일</th><th>유형</th><th>금액</th><th>전용면적</th><th>층</th></tr></thead><tbody>${
    rows.map(r => `<tr><td>${r.date}</td><td>${TYPE[r.type]}</td><td>${priceText(r)}</td><td>${r.area.toFixed(2)}㎡</td><td>${r.floor}</td></tr>`).join('')}</tbody></table></div>`;
}
function drawChart(rows) {
  if (!rows.length) { $('#chart').innerHTML = '<p class="muted">이 면적의 매매·전세 거래가 없습니다.</p>'; return; }
  const W = Math.max(320, $('#chart').clientWidth), H = 240, L_ = 58, R = 14, T = 12, B = 26;
  const t = r => new Date(r.date).getTime();
  const end = Date.now(), start = Math.min(end - 365 * 864e5, ...rows.map(t));
  const max = Math.max(...rows.map(r => r.price)) * 1.1;
  const x = v => L_ + (v - start) / (end - start) * (W - L_ - R), y = v => T + (1 - v / max) * (H - T - B);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="실거래가 추이">`;
  for (let i = 0; i <= 4; i++) {
    const v = max * i / 4;
    s += `<line x1="${L_}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e5ea"/><text x="${L_ - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#5b6270">${(v / 10000).toFixed(1)}억</text>`;
  }
  const d = new Date(start); d.setDate(1); d.setMonth(d.getMonth() + 1);
  for (; d.getTime() < end; d.setMonth(d.getMonth() + (W < 600 ? 3 : 1)))
    s += `<text x="${x(d.getTime())}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#5b6270">${d.getMonth() + 1}월</text>`;
  for (const [type, color] of [['sale', '#2a78d6'], ['jeonse', '#eb6834']])
    for (const r of rows.filter(r => r.type === type))
      s += `<circle cx="${x(t(r))}" cy="${y(r.price)}" r="5" fill="${color}" stroke="#fff" stroke-width="2"><title>${r.date} ${TYPE[type]} ${money(r.price)} · ${r.floor}층</title></circle>`;
  $('#chart').innerHTML = s + '</svg>';
}

/* ---------- 생활인프라 ---------- */
let places = [];
async function loadNearby(seq) {
  try {
    const d = await get('/api/nearby?id=' + encodeURIComponent(state.id));
    if (seq !== aptSeq) return;
    places = [];
    const box = (title, list, empty = '주변에서 확인되지 않습니다.') => `<div class="box"><h3>${title}</h3><ul>${
      list.length ? list.map(p => `<li><button class="place" data-i="${places.push(p) - 1}"><span>${esc(p.name)}</span><em>${p.approx ? '약 ' : ''}${meters(p.dist)}${walk(p.dist)}</em></button></li>`).join('') : `<li class="muted">${empty}</li>`}</ul></div>`;
    const osm = d.osmOk ? '약 1km 안에 지도에 등록된 곳이 없습니다.' : '지도 자료를 불러오지 못했습니다.';
    const sch = d.osmOk ? '지도에서 약 1km 안에 확인되는 학교가 없습니다. 배정학교는 교육청에서 확인하세요.' : osm;
    $('#infra').className = 'cols';
    $('#infra').innerHTML = [
      box('🚌 버스·BRT 정류장', d.bus, osm), box('🚆 역·주요 거점 <span class="muted">세종은 지하철 없음</span>', d.hubs),
      box('🏫 초등학교', d.elementary, sch), box('🏫 중학교', d.middle, sch), box('🎓 고등학교', d.high, sch),
      box('🧸 어린이집·유치원', d.kinder), box('🛒 대형마트·로컬푸드', d.bigmart), box('🥬 슈퍼마켓', d.supermarket), box('🏪 편의점', d.conveni),
      box('🏥 병원', d.hospital), box('🩺 의원', d.clinic), box('💊 약국', d.pharmacy),
      box('🏦 은행', d.bank, osm), box('🏛 관공서·도서관', d.public, osm), box('🌳 공원', d.park, osm),
    ].join('');
  } catch (e) {
    if (seq === aptSeq) $('#infra').textContent = '불러오지 못했습니다: ' + e.message;
  }
}

/* ---------- 상권 ---------- */
async function loadCommerce() {
  const seq = ++comSeq, id = state.id;
  try {
    const d = await get(`/api/commerce?id=${encodeURIComponent(id)}&radius=${state.radius}`);
    if (seq !== comSeq || id !== state.id) return;
    commerce = d;
    ringLayer.clearLayers();
    L.circle([d.coord.lat, d.coord.lng], { radius: d.radius, color: '#14284b', weight: 1, dashArray: '5 5', fillOpacity: .03 }).addTo(ringLayer);
    const bars = (title, list) => {
      const max = list[0]?.n || 1;
      return `<div><h3>${title}</h3>${list.map(x => `<div class="bar" title="${esc(x.name)} ${x.n}곳"><span>${esc(x.name)}</span><div><i style="width:${x.n / max * 100}%"></i></div><em>${x.n}</em></div>`).join('')}</div>`;
    };
    $('#commerce').className = '';
    $('#commerce').innerHTML = `<p style="margin-bottom:8px">반경 <b>${meters(d.radius)}</b> 안의 영업 점포 <b>${d.total.toLocaleString()}곳</b> <span class="muted">업종을 누르면 목록과 지도가 바뀝니다.</span></p>
      <div class="groups">${d.groups.map(g => `<button data-g="${g.name}"><b>${g.n}</b><span>${g.name}</span></button>`).join('')}</div>
      <div class="bars">${bars('업종 대분류', d.large)}${bars('중분류 상위 12', d.middle)}${bars('세부업종 상위 12', d.small)}</div>
      <input type="search" id="q" placeholder="상호·업종·건물명 검색" aria-label="점포 검색">
      <div class="scroll"><table><thead><tr><th>상호</th><th>업종</th><th>건물</th><th>거리</th></tr></thead><tbody id="storeRows"></tbody></table></div>`;
    renderStores();
  } catch (e) {
    if (seq === comSeq) $('#commerce').textContent = '불러오지 못했습니다: ' + e.message;
  }
}
let shown = [];
function renderStores() {
  const q = $('#q').value.trim();
  shown = commerce.stores.filter(s => (!state.group || s.groups.includes(state.group)) && (!q || `${s.name} ${s.s} ${s.bld}`.includes(q))).slice(0, 300);
  $('#storeRows').innerHTML = shown.map((s, i) => `<tr data-s="${i}" style="cursor:pointer"><td>${esc(s.name)}</td><td>${esc(s.s)}</td><td>${esc(s.bld)}</td><td>${meters(s.dist)}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">조건에 맞는 점포가 없습니다.</td></tr>';
  document.querySelectorAll('.groups button').forEach(b => b.classList.toggle('on', b.dataset.g === state.group));
}

/* ---------- 약도 ---------- */
async function loadYakdo() {
  try {
    const d = await get('/api/office');
    const W = 600, H = 360, dy = 0.0028;
    const dx = dy * (W / H) / Math.cos(d.office.lat * Math.PI / 180);
    const x = lng => (lng - (d.office.lng - dx)) / (2 * dx) * W, y = lat => (d.office.lat + dy - lat) / (2 * dy) * H;
    const width = { trunk: 16, primary: 15, secondary: 13, tertiary: 10, residential: 5, unclassified: 5 };
    const line = r => r.pts.map(p => `${x(p[1]).toFixed(1)},${y(p[0]).toFixed(1)}`).join(' ');
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="국제공인중개사사무소 약도"><rect width="${W}" height="${H}" fill="#eef0ea"/>`;
    for (const r of d.roads) s += `<polyline points="${line(r)}" fill="none" stroke="${width[r.kind] > 8 ? '#f3d489' : '#fff'}" stroke-width="${width[r.kind] || 4}" stroke-linecap="round" stroke-linejoin="round"/>`;
    const text = (tx, ty, label, size = 12, fill = '#3c4250', weight = 600) =>
      `<text x="${tx}" y="${ty}" text-anchor="middle" font-size="${size}" font-weight="${weight}" fill="${fill}" stroke="#fff" stroke-width="3" paint-order="stroke">${esc(label)}</text>`;
    const inside = (px, py) => px > 45 && px < W - 45 && py > 20 && py < H - 14;
    const done = new Set(), placed = [[W / 2, H / 2 - 40], [W / 2, H / 2]];
    const free = (px, py) => inside(px, py) && placed.every(([a, b]) => Math.abs(a - px) > 90 || Math.abs(b - py) > 22);
    for (const r of d.roads) {
      if (!r.name || done.has(r.name)) continue;
      const pt = r.pts.map(p => [x(p[1]), y(p[0])]).find(([px, py]) => free(px, py));
      if (pt) { done.add(r.name); placed.push(pt); s += text(pt[0], pt[1] + 4, r.name); }
    }
    let marks = 0;
    for (const p of d.pois.filter(p => p.name)) {
      const px = x(p.lng), py = y(p.lat);
      if (marks < 6 && free(px, py)) { marks++; placed.push([px, py]); s += `<circle cx="${px}" cy="${py}" r="4" fill="#5b6270"/>` + text(px, py - 8, p.name, 11); }
    }
    const cx = W / 2, cy = H / 2;
    s += `<circle cx="${cx}" cy="${cy}" r="7" fill="#c0392b" stroke="#fff" stroke-width="2"/>
      <path d="M${cx} ${cy - 6}l-9-18h18z" fill="#14284b"/>
      <rect x="${cx - 112}" y="${cy - 72}" width="224" height="48" rx="8" fill="#14284b"/>
      <text x="${cx}" y="${cy - 52}" text-anchor="middle" font-size="15" font-weight="800" fill="#fff">국제공인중개사사무소</text>
      <text x="${cx}" y="${cy - 34}" text-anchor="middle" font-size="12" fill="#e6c675">세종행복타워 108호</text>
      <g transform="translate(${W - 28},30)"><path d="M0-18 7 6 0 1-7 6z" fill="#14284b"/><text y="19" text-anchor="middle" font-size="11" fill="#14284b">N</text></g></svg>`;
    $('#yakdo').innerHTML = s;
  } catch (e) {
    $('#yakdo').innerHTML = '<p style="padding:20px">약도를 불러오지 못했습니다. 아래 지도 링크를 이용해 주세요.</p>';
  }
}

/* ---------- 이벤트 ---------- */
function seg(id, key, fn) {
  $('#' + id).addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll(`#${id} button`).forEach(x => x.classList.toggle('on', x === b));
    state[key] = key === 'radius' ? +b.dataset.v : b.dataset.v;
    fn();
  });
}
seg('period', 'period', () => {
  const isRange = state.period === 'range';
  $('#range').hidden = !isRange;
  if (isRange) { try { $('#from').showPicker(); } catch {} }
  loadTop();
});
seg('type', 'type', loadTop);
seg('sort', 'sort', loadTop);
seg('radius', 'radius', () => { if (apt) loadCommerce(); });
$('#apply').onclick = loadTop;
for (const i of [$('#from'), $('#to')]) i.addEventListener('click', () => { try { i.showPicker(); } catch {} });
$('#from').addEventListener('change', () => { try { $('#to').showPicker(); } catch {} });
$('#to').addEventListener('change', loadTop);
document.addEventListener('click', e => {
  const row = e.target.closest('#list button'), area = e.target.closest('[data-area]'), place = e.target.closest('.place'),
    group = e.target.closest('[data-g]'), store = e.target.closest('[data-s]');
  const pick = e.target.closest('[data-apt]');
  if (pick) { select(pick.dataset.apt); $('.mapcard').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (row) select(row.dataset.id);
  else if (area) { state.area = +area.dataset.area; renderHistory(); }
  else if (place) focusPlace(places[place.dataset.i]);
  else if (group) {
    state.group = state.group === group.dataset.g ? '' : group.dataset.g;
    renderStores();
    poiLayer.clearLayers();
    if (state.group) for (const s of shown) L.circleMarker([s.lat, s.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#2a78d6', fillOpacity: .9 }).bindPopup(esc(s.name)).addTo(poiLayer);
  } else if (store) focusPlace(shown[store.dataset.s]);
});
document.addEventListener('input', e => { if (e.target.id === 'q') renderStores(); if (e.target.id === 'aptq') renderAll(); });

$('#dong').addEventListener('change', e => { state.dong = e.target.value; loadTop(); renderAll(); });

/* ---------- 인쇄 · PDF ---------- */
$('#print').onclick = () => window.print();
window.addEventListener('beforeprint', () => map.invalidateSize({ animate: false }));
window.addEventListener('afterprint', () => map.invalidateSize({ animate: false }));
$('#pdf').onclick = async () => {
  const btn = $('#pdf');
  if (!window.html2canvas || !window.jspdf) return alert('PDF 도구를 불러오지 못했습니다. 인쇄 버튼에서 "PDF로 저장"을 선택해 주세요.');
  btn.disabled = true; btn.textContent = 'PDF 만드는 중…';
  document.body.classList.add('exporting');
  try {
    const pdf = new jspdf.jsPDF('p', 'mm', 'a4');
    const M = 8, W = 210 - M * 2, H = 297 - M * 2;
    let y = M;
    for (const el of document.querySelectorAll('header, #summary, .top, main > section.card, footer')) {
      const c = await html2canvas(el, { scale: 1.5, useCORS: true, backgroundColor: el.matches('header, footer') ? '#14284b' : '#ffffff' });
      const pxPerMm = c.width / W;
      if (y > M && y + c.height / pxPerMm > M + H) { pdf.addPage(); y = M; }
      for (let top = 0; top < c.height;) { // 한 쪽보다 긴 구역은 나눠 담는다
        const h = Math.min(c.height - top, Math.floor((M + H - y) * pxPerMm));
        const part = document.createElement('canvas');
        part.width = c.width; part.height = h;
        part.getContext('2d').drawImage(c, 0, top, c.width, h, 0, 0, c.width, h);
        pdf.addImage(part.toDataURL('image/jpeg', .9), 'JPEG', M, y, W, h / pxPerMm);
        top += h; y += h / pxPerMm + 3;
        if (top < c.height) { pdf.addPage(); y = M; }
      }
    }
    pdf.save(`세종시_아파트_TOP10_${state.dong || '전체'}_${iso(new Date())}.pdf`);
  } catch (e) {
    alert('PDF 저장에 실패했습니다: ' + e.message + '\n인쇄 버튼에서 "PDF로 저장"을 이용해 주세요.');
  } finally {
    document.body.classList.remove('exporting');
    btn.disabled = false; btn.textContent = '📄 PDF 저장';
  }
};

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
$('#to').value = iso(new Date());
$('#from').value = iso(new Date(Date.now() - 90 * 864e5));
$('#to').max = $('#from').max = $('#to').value;
loadTop();
loadAll();
loadYakdo();
