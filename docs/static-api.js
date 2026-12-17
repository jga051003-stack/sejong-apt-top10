// 공개판: 서버 대신 저장된 자료(data/)로 브라우저에서 계산한다
(() => {
  const memo = {};
  const load = f => memo[f] ??= fetch('data/' + f).then(r => { if (!r.ok) throw new Error('자료를 찾을 수 없습니다.'); return r.json(); })
    .catch(e => { delete memo[f]; throw e; });
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return fmt(d); };
  const dist = (a, b) => {
    const r = Math.PI / 180;
    const x = (b.lng - a.lng) * r * Math.cos((a.lat + b.lat) * r / 2), y = (b.lat - a.lat) * r;
    return Math.round(Math.sqrt(x * x + y * y) * 6371000);
  };
  const median = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const nearest = (list, c, n, within = Infinity) => {
    const seen = new Set();
    return list.map(x => ({ name: x.name ?? x.n, lat: x.lat, lng: x.lng, dist: dist(c, x) })).sort((a, b) => a.dist - b.dist)
      .filter(x => x.dist <= within && !seen.has(x.name) && seen.add(x.name)).slice(0, n);
  };

  async function top(q) {
    const [all, meta, book] = await Promise.all([load('deals.json'), load('meta.json'), load('roster.json')]);
    const type = q.type;
    let from, to;
    if (q.period === 'range') {
      if (!q.from || !q.to) throw new Error('시작일과 종료일을 선택해 주세요.');
      [from, to] = q.from <= q.to ? [q.from, q.to] : [q.to, q.from];
      if (from < meta.from) throw new Error(`공개판은 ${meta.from} 이후 자료만 제공합니다.`);
    } else {
      to = all.filter(r => r.type === type && r.date <= meta.built).reduce((a, r) => r.date > a ? r.date : a, '') || meta.built;
      from = addDays(to, q.period === 'day' ? 0 : q.period === 'week' ? -6 : -29);
    }
    const area = r => r.dong.split(' ')[0];
    const period = all.filter(r => r.type === type && r.date >= from && r.date <= to);
    const perDong = {};
    for (const r of new Map(book.map(r => [r.id, r])).values()) perDong[area(r)] = (perDong[area(r)] || 0) + 1;
    const dongs = Object.entries(perDong).map(([name, n]) => ({ name, n }))
      .sort((a, b) => /[읍면]$/.test(a.name) - /[읍면]$/.test(b.name) || a.name.localeCompare(b.name, 'ko'));
    const rows = q.dong ? period.filter(r => area(r) === q.dong) : period;
    const rank = type === 'wolse' ? (a, b) => b.monthly - a.monthly || b.price - a.price : (a, b) => b.price - a.price;
    const groups = new Map();
    for (const r of rows) (groups.get(r.id) || groups.set(r.id, []).get(r.id)).push(r);
    const list = [...groups.values()].map(g => (g.sort((a, b) => rank(a, b) || b.date.localeCompare(a.date)), { ...g[0], count: g.length }));
    list.sort(q.sort === 'count' ? (a, b) => b.count - a.count || rank(a, b) : rank);
    const avg = k => rows.length ? Math.round(rows.reduce((s, r) => s + r[k], 0) / rows.length) : 0;
    const traded = list.length;
    if (q.dong) {
      const shown = new Set(list.map(r => r.id)), mine = book.filter(r => area(r) === q.dong);
      const older = mine.filter(r => r.type === type && !shown.has(r.id)).sort(rank).map(r => ({ ...r, count: 0 }));
      older.forEach(r => shown.add(r.id));
      const none = [...new Map(mine.filter(r => !shown.has(r.id)).map(r => [r.id, r])).values()]
        .sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(r => ({ ...r, count: 0, none: true }));
      list.push(...older, ...none);
    }
    return { type, from, to, dongs, total: rows.length, apts: traded, avgPrice: avg('price'), avgMonthly: avg('monthly'), list: q.dong ? list : list.slice(0, 10) };
  }

  const info = id => load(`apt/${encodeURIComponent(id)}.json`);
  async function apt(q) {
    const [d, all] = await Promise.all([info(q.id), load('deals.json')]);
    const cut = new Date(); cut.setFullYear(cut.getFullYear() - 1);
    const history = all.filter(r => r.id === q.id && r.date >= fmt(cut)).sort((a, b) => b.date.localeCompare(a.date));
    return { ...d, history, kapt: { status: 'unregistered' } };
  }

  // 학교·정류장·공원은 방문자의 브라우저가 OpenStreetMap에서 직접 받는다
  async function osm(c) {
    const get = async k => {
      const dy = 0.01 * k, dx = 0.015 * k;
      const bbox = [c.lng - dx, c.lat - dy, c.lng + dx, c.lat + dy].map(v => v.toFixed(5)).join(',');
      const r = await fetch(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox}`);
      if (!r.ok) throw new Error('지도 자료 오류');
      return (await r.json()).elements;
    };
    const key = 'osm' + c.lat + c.lng;
    return memo[key] ??= get(1).catch(() => get(0.5)).then(els => {
      const nodes = new Map(els.filter(e => e.type === 'node').map(e => [e.id, e]));
      const pois = [];
      for (const e of els) {
        const t = e.tags; if (!t) continue;
        const pts = e.type === 'node' ? [e] : (e.nodes || []).map(i => nodes.get(i)).filter(Boolean);
        const kind = t.highway === 'bus_stop' ? 'bus' : t.leisure === 'park' ? 'park' : /^(kindergarten|childcare)$/.test(t.amenity) ? 'kinder'
          : t.amenity === 'school' && /(초등|중|고등)학교/.test(t.name || '') ? 'school'
          : /^(bank|library|police|post_office|townhall|community_centre)$/.test(t.amenity) ? t.amenity : null;
        if (kind && pts.length) pois.push({ kind, name: t.name || '', lat: median(pts.map(p => p.lat)), lng: median(pts.map(p => p.lon)) });
      }
      return pois;
    }).catch(e => { delete memo[key]; throw e; });
  }

  async function nearby(q) {
    const [{ coord }, S] = await Promise.all([info(q.id), load('stores.json')]);
    const pois = await osm(coord).catch(() => null);
    const poi = k => (pois || []).filter(p => p.kind === k).map(p => ({ ...p, name: p.name || (k === 'bus' ? '버스정류장(이름 미등록)' : '') })).filter(p => p.name);
    const by = f => S.filter(f);
    const school = re => nearest(poi('school').filter(s => re.test(s.name)), coord, 3);
    return {
      coord, osmOk: !!pois,
      bus: nearest(poi('bus'), coord, 5),
      hubs: RULES.HUBS.map(h => ({ ...h, dist: dist(coord, h) })).sort((a, b) => a.dist - b.dist),
      elementary: school(/초등학교/), middle: school(/중학교/), high: school(/고등학교/),
      kinder: nearest([...poi('kinder'), ...by(s => /어린이집|유치원/.test(s.n) && s.l === '교육')], coord, 5, 1500),
      bigmart: nearest(by(s => s.l === '소매' && RULES.BIG.test(s.n) && !/주차|약국|안경|의류/.test(s.n)), coord, 4),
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

  async function commerce(q) {
    const [{ coord }, S] = await Promise.all([info(q.id), load('stores.json')]);
    const radius = +q.radius || 500;
    const near = S.map(s => ({ ...s, dist: dist(coord, s) })).filter(s => s.dist <= radius).sort((a, b) => a.dist - b.dist);
    const count = k => Object.entries(near.reduce((o, s) => (o[s[k]] = (o[s[k]] || 0) + 1, o), {})).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
    return {
      coord, radius, total: near.length, large: count('l'), middle: count('m').slice(0, 12), small: count('s').slice(0, 12),
      groups: RULES.GROUPS.map(([name, f]) => ({ name, n: near.filter(f).length })),
      stores: near.map(s => ({ name: s.n, l: s.l, s: s.s, dist: s.dist, lat: s.lat, lng: s.lng, bld: s.bld, groups: RULES.GROUPS.filter(([, f]) => f(s)).map(g => g[0]) })),
    };
  }

  const routes = { '/api/roster': () => load('roster.json'), '/api/top': top, '/api/apt': apt, '/api/nearby': nearby, '/api/commerce': commerce, '/api/office': () => load('office.json') };
  window.STATIC_API = url => {
    const u = new URL(url, location.href);
    return routes[u.pathname.slice(u.pathname.indexOf('/api/'))](Object.fromEntries(u.searchParams));
  };
})();
