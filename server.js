// 세종시 아파트 TOP10 — 로컬 서버 (Node 18+ 내장 기능만 사용)
const http = require('http');
const fs = require('fs');
const path = require('path');

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const KEY = cfg.serviceKey;
const PORT = process.env.PORT || cfg.port || 3000;
const CACHE = path.join(__dirname, 'cache');
const PUB = path.join(__dirname, 'public');
fs.mkdirSync(CACHE, { recursive: true });

const OFFICE = { lat: 36.480234, lng: 127.261812 };
const HOUR = 3600e3, DAY = 24 * HOUR;
const UA = { 'User-Agent': 'sejong-apt-dashboard/1.0' };

/* ---------- 공통 ---------- */
const inflight = new Map();
async function cached(name, ttl, fn) {
  const file = path.join(CACHE, name + '.json');
  let old = null;
  try {
    old = { data: JSON.parse(fs.readFileSync(file, 'utf8')), age: Date.now() - fs.statSync(file).mtimeMs };
    if (old.age < ttl) return old.data;
  } catch {}
  if (!inflight.has(name)) {
    inflight.set(name, (async () => {
      try {
        const data = await fn();
        fs.writeFileSync(file, JSON.stringify(data));
        return data;
      } catch (e) {
        if (old) return old.data; // 갱신 실패 시 이전 자료 사용
        throw e;
      } finally { inflight.delete(name); }
    })());
  }
  return inflight.get(name);
}
async function fetchText(url, ms = 30000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  const t = await r.text();
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return t;
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}
const num = v => Number(String(v ?? '').replace(/,/g, '').trim()) || 0;
function dist(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos((a.lat + b.lat) * r / 2);
  const y = (b.lat - a.lat) * r;
  return Math.round(Math.sqrt(x * x + y * y) * R);
}

/* ---------- 실거래가 ---------- */
function parseItems(xml) {
  if (!/<resultCode>0+<\/resultCode>/.test(xml)) {
    const m = xml.match(/<(?:returnAuthMsg|resultMsg)>([^<]*)/);
    throw new Error('공공데이터 API 오류: ' + (m ? m[1] : '알 수 없음'));
  }
  return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map(it => {
    const o = {};
    for (const m of it.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) o[m[1]] = m[2].trim().replace(/&amp;/g, '&');
    return o;
  });
}
function ym(d) { return d.getFullYear() * 100 + d.getMonth() + 1; }
function monthsBetween(from, to) {
  const out = [];
  const d = new Date(+from.slice(0, 4), +from.slice(5, 7) - 1, 1);
  const end = +to.slice(0, 4) * 100 + +to.slice(5, 7);
  while (ym(d) <= end) { out.push(ym(d)); d.setMonth(d.getMonth() + 1); }
  return out;
}
function lastMonths(n) {
  const d = new Date(); d.setDate(1);
  const out = [];
  for (let i = 0; i < n; i++) { out.unshift(ym(d)); d.setMonth(d.getMonth() - 1); }
  return out;
}
async function monthData(kind, month) {
  const svc = kind === 'trade' ? 'RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev' : 'RTMSDataSvcAptRent/getRTMSDataSvcAptRent';
  const recent = lastMonths(3).includes(month);
  return cached(`${kind}-${month}`, recent ? HOUR : 7 * DAY, async () => {
    const xml = await fetchText(`https://apis.data.go.kr/1613000/${svc}?serviceKey=${KEY}&LAWD_CD=36110&DEAL_YMD=${month}&numOfRows=10000&pageNo=1`);
    return parseItems(xml).filter(x => x.cdealType !== 'O').map(x => ({
      id: x.aptSeq, name: x.aptNm,
      type: kind === 'trade' ? 'sale' : (num(x.monthlyRent) > 0 ? 'wolse' : 'jeonse'),
      price: num(kind === 'trade' ? x.dealAmount : x.deposit),
      monthly: num(x.monthlyRent),
      area: num(x.excluUseAr), floor: num(x.floor), build: num(x.buildYear),
      date: `${x.dealYear}-${String(x.dealMonth).padStart(2, '0')}-${String(x.dealDay).padStart(2, '0')}`,
      dong: x.umdNm, jibun: x.jibun, umdCd: x.umdCd || '',
      road: kind === 'trade'
        ? (x.roadNm ? `${x.roadNm} ${num(x.roadNmBonbun)}${num(x.roadNmBubun) ? '-' + num(x.roadNmBubun) : ''}` : '')
        : (x.roadnm || ''),
    }));
  });
}
async function deals(months, types = ['trade', 'rent']) {
  const jobs = types.flatMap(k => months.map(m => [k, m]));
  return (await pool(jobs, 4, ([k, m]) => monthData(k, m))).flat();
}

const fmtDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return fmtDate(d); };

// 단지 명부: 최근 10년 안에 거래가 있었던 단지별·유형별 가장 최근 거래
async function roster() {
  const latest = new Map();
  for (const r of await deals(lastMonths(120))) {
    const k = r.id + r.type;
    if (!latest.has(k) || latest.get(k).date < r.date) latest.set(k, r);
  }
  return [...latest.values()];
}

async function apiTop(q) {
  const type = ['sale', 'jeonse', 'wolse'].includes(q.type) ? q.type : 'sale';
  const kinds = [type === 'sale' ? 'trade' : 'rent'];
  let from, to, rows;
  if (q.period === 'range') {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!re.test(q.from) || !re.test(q.to)) throw new Error('시작일과 종료일을 선택해 주세요.');
    [from, to] = q.from <= q.to ? [q.from, q.to] : [q.to, q.from];
    const months = monthsBetween(from, to);
    if (months.length > 36) throw new Error('기간은 최대 36개월까지 조회할 수 있습니다.');
    rows = await deals(months, kinds);
  } else {
    rows = await deals(lastMonths(3), kinds);
    const today = fmtDate(new Date());
    to = rows.filter(r => r.type === type && r.date <= today).reduce((a, r) => r.date > a ? r.date : a, '') || today;
    from = addDays(to, q.period === 'day' ? 0 : q.period === 'week' ? -6 : -29);
  }
  const area = r => r.dong.split(' ')[0]; // 읍·면은 리 단위를 합침
  const period = rows.filter(r => r.type === type && r.date >= from && r.date <= to);
  const all = await roster();
  const perDong = {};
  for (const r of new Map(all.map(r => [r.id, r])).values()) perDong[area(r)] = (perDong[area(r)] || 0) + 1;
  const dongs = Object.entries(perDong).map(([name, n]) => ({ name, n }))
    .sort((a, b) => /[읍면]$/.test(a.name) - /[읍면]$/.test(b.name) || a.name.localeCompare(b.name, 'ko'));
  const inRange = q.dong ? period.filter(r => area(r) === q.dong) : period;
  const rank = type === 'wolse'
    ? (a, b) => b.monthly - a.monthly || b.price - a.price
    : (a, b) => b.price - a.price;
  const groups = new Map();
  for (const r of inRange) {
    if (!groups.has(r.id)) groups.set(r.id, []);
    groups.get(r.id).push(r);
  }
  const list = [...groups.values()].map(g => {
    g.sort((a, b) => rank(a, b) || b.date.localeCompare(a.date));
    return { ...g[0], count: g.length };
  });
  list.sort(q.sort === 'count' ? (a, b) => b.count - a.count || rank(a, b) : rank);
  const avg = k => inRange.length ? Math.round(inRange.reduce((s, r) => s + r[k], 0) / inRange.length) : 0;
  const traded = list.length;
  // 동을 고르면 그 동의 단지를 전부 보여준다 (기간 내 거래 → 이전 거래 → 해당 유형 거래 없음)
  if (q.dong) {
    const shown = new Set(list.map(r => r.id)), mine = all.filter(r => area(r) === q.dong);
    const older = mine.filter(r => r.type === type && !shown.has(r.id)).sort(rank).map(r => ({ ...r, count: 0 }));
    older.forEach(r => shown.add(r.id));
    const none = [...new Map(mine.filter(r => !shown.has(r.id)).map(r => [r.id, r])).values()]
      .sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(r => ({ ...r, count: 0, none: true }));
    list.push(...older, ...none);
  }
  return { type, from, to, dongs, total: inRange.length, apts: traded, avgPrice: avg('price'), avgMonthly: avg('monthly'), list: q.dong ? list : list.slice(0, 10) };
}

/* ---------- 상가정보(소상공인진흥공단) ---------- */
let storesMem = null;
async function stores() {
  if (storesMem && Date.now() - storesMem.at < DAY) return storesMem.list;
  const list = await cached('stores', 14 * DAY, async () => {
    const all = [];
    for (let p = 1; p <= 80; p++) {
      const j = JSON.parse(await fetchText(`https://apis.data.go.kr/B553077/api/open/sdsc2/storeListInDong?serviceKey=${KEY}&divId=ctprvnCd&key=36&type=json&numOfRows=1000&pageNo=${p}`, 60000));
      all.push(...j.body.items);
      if (all.length >= j.body.totalCount) break;
    }
    return all.map(s => ({
      n: s.bizesNm + (s.brchNm ? ' ' + s.brchNm : ''), l: s.indsLclsNm, m: s.indsMclsNm, s: s.indsSclsNm,
      lat: +s.lat, lng: +s.lon, ld: s.ldongCd.slice(5), bun: +s.lnoMnno || 0, ji: +s.lnoSlno || 0,
      road: String(s.rdnm || '').split(' ').pop(), bm: +s.bldMnno || 0, bs: +s.bldSlno || 0,
      bld: s.bldNm || '', dong: String(s.lnoAdr || '').replace(/^(세종특별자치시 )+/, '').replace(/ (산 )?[\d-]+$/, ''),
    }));
  });
  storesMem = { at: Date.now(), list };
  return list;
}
const median = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
const center = hits => ({ lat: median(hits.map(h => h.lat)), lng: median(hits.map(h => h.lng)) });

function parseRoad(addr) {
  const m = String(addr || '').match(/([가-힣0-9]+(?:로|길))\s*(\d+)(?:-(\d+))?/);
  return m ? { road: m[1], bm: +m[2], bs: +(m[3] || 0) } : null;
}
let nomQueue = Promise.resolve();
function nominatim(q) { // 이용정책: 초당 1건
  const run = nomQueue.then(async () => {
    await new Promise(r => setTimeout(r, 1100));
    const j = JSON.parse(await fetchText(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=kr&q=${encodeURIComponent(q)}`, 15000));
    return j[0] ? { lat: +j[0].lat, lng: +j[0].lon } : null;
  });
  nomQueue = run.catch(() => null);
  return run.catch(() => null);
}
async function geocode({ ldong, jibun, road, dong }) {
  const S = await stores();
  if (ldong && jibun) {
    const [bun, ji = 0] = String(jibun).split('-').map(Number);
    const hit = S.filter(s => s.ld === ldong && s.bun === bun && s.ji === (ji || 0));
    if (hit.length) return { ...center(hit), accuracy: '지번 일치' };
  }
  const r = parseRoad(road);
  if (r) {
    const hit = S.filter(s => s.road === r.road && s.bm === r.bm && s.bs === r.bs);
    if (hit.length) return { ...center(hit), accuracy: '도로명 일치' };
    const n = await nominatim(`${r.road} ${r.bm}, 세종특별자치시`);
    if (n) return { ...n, accuracy: '도로명 검색(근사)' };
    const same = S.filter(s => s.road === r.road).sort((a, b) => Math.abs(a.bm - r.bm) - Math.abs(b.bm - r.bm));
    if (same.length && Math.abs(same[0].bm - r.bm) <= 40) return { lat: same[0].lat, lng: same[0].lng, accuracy: '인접 건물번호(근사)' };
  }
  const area = S.filter(s => s.dong === dong);
  if (area.length) return { ...center(area), accuracy: '동 중심(위치 부정확)' };
  return { ...OFFICE, accuracy: '위치 확인 불가' };
}

/* ---------- 단지 상세 ---------- */
async function aptDeals(id) {
  const rows = (await deals(lastMonths(12))).filter(r => r.id === id);
  if (rows.length) return rows;
  // 최근 12개월 거래가 없으면 이미 받아둔 과거 자료에서 검색
  return fs.readdirSync(CACHE).filter(f => /^(trade|rent)-\d{6}\.json$/.test(f))
    .flatMap(f => JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8'))).filter(r => r.id === id);
}
async function aptBase(id) {
  const rows = await aptDeals(id);
  if (!rows.length) throw new Error('해당 단지의 거래 자료를 찾을 수 없습니다.');
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const pick = k => rows.find(r => r[k])?.[k] || '';
  const base = { id, name: rows[0].name, dong: rows[0].dong, jibun: pick('jibun'), road: pick('road'), build: pick('build'), umdCd: pick('umdCd') };
  if (!base.umdCd) base.umdCd = (await stores()).find(s => s.dong === base.dong)?.ld || '';
  const coord = await cached(`geo-${id}`, 30 * DAY, () => geocode({ ldong: base.umdCd, jibun: base.jibun, road: base.road, dong: base.dong }));
  return { base, coord, rows };
}

async function building(base) {
  if (!base.umdCd || !base.jibun) return null;
  const [bun, ji = '0'] = base.jibun.split('-');
  return cached(`bld-${base.id}`, 30 * DAY, async () => {
    const get = async op => {
      const out = [];
      for (let p = 1; p <= 5; p++) {
        const j = JSON.parse(await fetchText(`https://apis.data.go.kr/1613000/BldRgstHubService/${op}?serviceKey=${KEY}&sigunguCd=36110&bjdongCd=${base.umdCd}&bun=${bun.padStart(4, '0')}&ji=${ji.padStart(4, '0')}&_type=json&numOfRows=100&pageNo=${p}`));
        const items = [].concat(j.response.body.items?.item || []);
        out.push(...items);
        if (out.length >= +j.response.body.totalCount || !items.length) break;
      }
      return out;
    };
    const [recap, titles] = await Promise.all([get('getBrRecapTitleInfo'), get('getBrTitleInfo')]);
    if (!recap.length && !titles.length) return null;
    const r = recap[0] || {};
    const homes = titles.filter(t => num(t.hhldCnt) > 0);
    const sum = (a, k) => a.reduce((s, t) => s + num(t[k]), 0);
    const max = (a, k) => a.reduce((s, t) => Math.max(s, num(t[k])), 0);
    const parking = x => ['indrMechUtcnt', 'oudrMechUtcnt', 'indrAutoUtcnt', 'oudrAutoUtcnt'].reduce((s, k) => s + num(x[k]), 0);
    const approvals = titles.map(t => String(t.useAprDay || '').trim()).filter(d => d.length === 8).sort();
    const facilities = new Set();
    for (const t of titles) {
      for (let p of String(t.etcPurps || '').replace(/제?\s*1\s*[,·및]*\s*(제)?\s*2\s*종\s*/g, '').split(/[,/·]|\s및\s/)) {
        p = p.replace(/\(.*?\)|[()]/g, '').trim();
        if (p && !/^(공동주택|아파트|부대|복리|지하|주차장$|계단|승강|홀$)/.test(p)) facilities.add(p);
      }
    }
    const tech = /근무자|전기|발전|기계|펌프|열교환|방재|MDF|저수|정화|쓰레기|휀|팬룸/i;
    return {
      approval: String(r.useAprDay || '').trim() || approvals[0] || '',
      households: num(r.hhldCnt) || sum(titles, 'hhldCnt'),
      parking: parking(r) || titles.reduce((s, t) => s + parking(t), 0),
      dongs: num(r.mainBldCnt) || homes.length,
      floors: max(homes, 'grndFlrCnt'), basement: max(titles, 'ugrndFlrCnt'),
      elevators: sum(titles, 'rideUseElvtCnt') + sum(titles, 'emgenUseElvtCnt'),
      siteArea: num(r.platArea), totalArea: num(r.totArea) || sum(titles, 'totArea'),
      far: Math.round(num(r.vlRat) * 100) / 100, bcr: Math.round(num(r.bcRat) * 100) / 100,
      structure: homes[0]?.strctCdNm?.trim() || '',
      community: [...facilities].filter(f => !tech.test(f)),
    };
  });
}

/* ---------- K-apt (활용신청 후 자동 표시) ---------- */
const KAPT = 'https://apis.data.go.kr/1613000';
const norm = s => String(s || '').replace(/\(.*?\)|\s|아파트|마을|단지/g, '');
async function kapt(base) {
  try {
    const list = await cached('kapt-list', 7 * DAY, async () => {
      const j = JSON.parse(await fetchText(`${KAPT}/AptListService4/getSigunguAptList4?serviceKey=${KEY}&sigunguCode=36110&numOfRows=1000&_type=json`));
      const b = j.response.body;
      return [].concat(b.items?.item || b.items || []);
    });
    const [bun] = base.jibun.split('-');
    const hit = list.find(a => norm(a.kaptName) === norm(base.name))
      || list.find(a => String(a.bjdCode || '').endsWith(base.umdCd) && norm(a.kaptName).includes(norm(base.name).slice(-4)) && bun);
    if (!hit) return { status: 'nomatch' };
    const one = async (svc, extra = '') => {
      const j = JSON.parse(await fetchText(`${KAPT}/${svc}?serviceKey=${KEY}&kaptCode=${hit.kaptCode}${extra}&_type=json`));
      return j.response.body.item || {};
    };
    const info = await cached(`kapt-${hit.kaptCode}`, 7 * DAY, async () => ({
      basic: await one('AptBasisInfoServiceV5/getAphusBassInfoV5'),
      detail: await one('AptBasisInfoServiceV5/getAphusDtlInfoV5').catch(() => ({})),
    }));
    return { status: 'ok', ...info, fee: await fee(hit.kaptCode, num(info.basic.kaptdaCnt)).catch(() => null) };
  } catch {
    return { status: 'unregistered' };
  }
}
async function fee(code, households) {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 3);
  const month = String(ym(d));
  return cached(`fee-${code}-${month}`, 7 * DAY, async () => {
    const ops = { 인건비: 'Labor', 청소비: 'Cleaning', 경비비: 'Guard', 소독비: 'Disinfection', 승강기유지비: 'ElevatorMntnc', 수선비: 'Repairs' };
    const items = [];
    for (const [label, op] of Object.entries(ops)) {
      try {
        const j = JSON.parse(await fetchText(`${KAPT}/AptCmnuseManageCostServiceV3/getHsmp${op}CostInfoV3?serviceKey=${KEY}&kaptCode=${code}&searchDate=${month}&_type=json`));
        const total = Object.entries(j.response.body.item || {})
          .filter(([k]) => !/code|name|date/i.test(k)).reduce((s, [, v]) => s + num(v), 0);
        if (total) items.push({ label, total });
      } catch {}
    }
    if (!items.length) throw new Error('no fee');
    const total = items.reduce((s, i) => s + i.total, 0);
    return { month, items, total, perHousehold: households ? Math.round(total / households) : 0 };
  });
}

async function apiApt(q) {
  const { base, coord, rows } = await aptBase(q.id);
  const [bld, k] = await Promise.all([building(base).catch(() => null), kapt(base)]);
  return { base, coord, building: bld, kapt: k, history: rows.map(r => ({ type: r.type, date: r.date, price: r.price, monthly: r.monthly, area: r.area, floor: r.floor })) };
}

/* ---------- 학교 / 교통 / 생활시설 ---------- */
async function osmAround(coord) {
  const key = `osm2-${coord.lat.toFixed(4)}-${coord.lng.toFixed(4)}`;
  return cached(key, 30 * DAY, async () => {
    const load = async k => {
      const dy = 0.01 * k, dx = 0.015 * k;
      const bbox = [coord.lng - dx, coord.lat - dy, coord.lng + dx, coord.lat + dy].map(v => v.toFixed(5)).join(',');
      return JSON.parse(await fetchText(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox}`, 60000)).elements;
    };
    const els = await load(1).catch(() => load(0.5)); // 자료가 너무 많으면 범위를 줄여 재시도
    const nodes = new Map(els.filter(e => e.type === 'node').map(e => [e.id, e]));
    const pois = [], roads = [];
    for (const e of els) {
      const t = e.tags; if (!t) continue;
      const pts = e.type === 'node' ? [e] : (e.nodes || []).map(i => nodes.get(i)).filter(Boolean);
      if (e.type === 'way' && /^(trunk|primary|secondary|tertiary|residential|unclassified)$/.test(t.highway || '')) {
        roads.push({ name: t.name || '', kind: t.highway, pts: pts.map(p => [p.lat, p.lon]) });
      }
      const kind = t.highway === 'bus_stop' ? 'bus' : t.leisure === 'park' ? 'park' : t.amenity === 'kindergarten' || t.amenity === 'childcare' ? 'kinder'
        : t.amenity === 'school' && /(초등|중|고등)학교/.test(t.name || '') ? 'school'
        : ['bank', 'library', 'police', 'post_office', 'townhall', 'community_centre', 'hospital'].includes(t.amenity) ? t.amenity : null;
      if (kind && pts.length) pois.push({ kind, name: t.name || '', lat: median(pts.map(p => p.lat)), lng: median(pts.map(p => p.lon)) });
    }
    return { pois, roads };
  });
}
const nearest = (list, coord, n, within = Infinity) => {
  const seen = new Set();
  return list.map(x => ({ name: x.name ?? x.n, lat: x.lat, lng: x.lng, dist: dist(coord, x), sub: x.sub, approx: x.approx }))
    .sort((a, b) => a.dist - b.dist)
    .filter(x => x.dist <= within && !seen.has(x.name + (x.name ? '' : x.dist)) && seen.add(x.name + (x.name ? '' : x.dist)))
    .slice(0, n);
};
const HUBS = [
  { name: '조치원역 (경부·충북선)', lat: 36.6011, lng: 127.2962 },
  { name: '부강역 (경부선)', lat: 36.5266, lng: 127.3681 },
  { name: '전의역 (경부선)', lat: 36.6806, lng: 127.1958 },
  { name: '오송역 (KTX·SRT, 청주)', lat: 36.6200, lng: 127.3275 },
  { name: '정부세종청사', lat: 36.5040, lng: 127.2650 },
  { name: '세종시청', lat: 36.4801, lng: 127.2890 },
];
const BIG = /(이마트(?!24)|홈플러스(?!익스)|롯데마트|코스트코|하나로마트|농협하나로|트레이더스|싱싱장터|로컬푸드)/;
async function apiNearby(q) {
  const { coord } = await aptBase(q.id);
  const [S, osm] = await Promise.all([stores(), osmAround(coord).catch(() => null)]);
  const poi = k => (osm?.pois || []).filter(p => p.kind === k).map(p => ({ ...p, name: p.name || (k === 'bus' ? '버스정류장(이름 미등록)' : '') })).filter(p => p.name);
  const by = pred => S.filter(pred);
  const school = re => nearest(poi('school').filter(s => re.test(s.name)), coord, 3);
  return {
    coord, osmOk: !!osm,
    bus: nearest(poi('bus'), coord, 5),
    hubs: HUBS.map(h => ({ ...h, dist: dist(coord, h) })).sort((a, b) => a.dist - b.dist),
    elementary: school(/초등학교/), middle: school(/중학교/), high: school(/고등학교/),
    kinder: nearest([...poi('kinder'), ...by(s => /어린이집|유치원/.test(s.n) && s.l === '교육')], coord, 5, 1500),
    bigmart: nearest(by(s => s.l === '소매' && BIG.test(s.n) && !/주차|약국|안경|의류/.test(s.n)), coord, 4),
    supermarket: nearest(by(s => s.s === '슈퍼마켓'), coord, 5),
    conveni: nearest(by(s => s.s === '편의점' && s.n !== '업소명없음'), coord, 5),
    hospital: nearest(by(s => s.m === '병원'), coord, 4),
    clinic: nearest(by(s => s.m === '의원'), coord, 5),
    pharmacy: nearest(by(s => s.s === '약국'), coord, 4),
    bank: nearest(poi('bank'), coord, 4),
    public: nearest([...poi('townhall'), ...poi('community_centre'), ...poi('police'), ...poi('post_office'), ...poi('library')], coord, 5),
    park: nearest(poi('park'), coord, 5),
  };
}

/* ---------- 상권 ---------- */
const GROUPS = [
  ['카페', s => s.s === '카페'], ['음식점', s => s.l === '음식' && s.s !== '카페' && s.m !== '주점'], ['주점', s => s.m === '주점'],
  ['편의점', s => s.s === '편의점'], ['마트·슈퍼', s => s.s === '슈퍼마켓'], ['병·의원', s => s.m === '의원' || s.m === '병원'],
  ['약국', s => s.s === '약국'], ['학원', s => s.l === '교육'], ['미용·뷰티', s => s.m === '이용·미용'],
  ['세탁', s => s.m === '세탁'], ['운동시설', s => s.m === '스포츠 서비스' || s.s === '요가/필라테스 학원'], ['스터디카페', s => s.s === '독서실/스터디 카페'],
  ['부동산', s => s.l === '부동산'], ['반려동물', s => /애완|동물병원/.test(s.s)], ['자동차', s => /자동차|주유소|충전소/.test(s.m + s.s)],
];
async function apiCommerce(q) {
  const { coord } = await aptBase(q.id);
  const radius = [300, 500, 1000].includes(+q.radius) ? +q.radius : 500;
  const near = (await stores()).map(s => ({ ...s, dist: dist(coord, s) })).filter(s => s.dist <= radius).sort((a, b) => a.dist - b.dist);
  const count = key => Object.entries(near.reduce((o, s) => (o[s[key]] = (o[s[key]] || 0) + 1, o), {}))
    .map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  return {
    coord, radius, total: near.length,
    large: count('l'), middle: count('m').slice(0, 12), small: count('s').slice(0, 12),
    groups: GROUPS.map(([name, f]) => ({ name, n: near.filter(f).length })),
    stores: near.map(s => ({ name: s.n, l: s.l, s: s.s, dist: s.dist, lat: s.lat, lng: s.lng, bld: s.bld, groups: GROUPS.filter(([, f]) => f(s)).map(g => g[0]) })),
  };
}

async function apiOffice() {
  const osm = await osmAround(OFFICE);
  return { office: OFFICE, roads: osm.roads, pois: osm.pois };
}

/* ---------- HTTP ---------- */
const routes = { '/api/roster': roster, '/api/top': apiTop, '/api/apt': apiApt, '/api/nearby': apiNearby, '/api/commerce': apiCommerce, '/api/office': apiOffice };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (routes[url.pathname]) {
    try {
      const data = await routes[url.pathname](Object.fromEntries(url.searchParams));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    } catch (e) {
      const msg = String(e.message || e).replaceAll(KEY, '***');
      console.error(url.pathname, msg);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: msg }));
    }
    return;
  }
  const file = path.join(PUB, url.pathname === '/' ? 'index.html' : path.normalize(decodeURIComponent(url.pathname)));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': (MIME[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' });
    res.end(buf);
  });
});
module.exports = { roster, deals, lastMonths, aptBase, building, stores, osmAround, GROUPS, HUBS, BIG, OFFICE, KEY };
if (require.main === module) server.listen(PORT, '127.0.0.1', () => {
  console.log(`세종시 아파트 TOP10  →  http://localhost:${PORT}`);
  stores().catch(e => console.error('사전 적재 실패:', e.message)); // 첫 화면 지연 감소
});
