// 공개판 만들기: 실거래·건축물·상가 자료를 미리 받아 docs/ 에 저장한다 (인증키는 포함되지 않음)
const fs = require('fs');
const path = require('path');
const S = require('./server.js');

const OUT = path.join(__dirname, 'docs');
const write = (f, data) => fs.writeFileSync(path.join(OUT, f), data);
const today = new Date().toLocaleDateString('sv-SE');

(async () => {
  fs.mkdirSync(path.join(OUT, 'data', 'apt'), { recursive: true });
  fs.cpSync(path.join(__dirname, 'public'), OUT, { recursive: true });

  const months = S.lastMonths(24);
  const rows = await S.deals(months);
  write('data/deals.json', JSON.stringify(rows));
  console.log('실거래', rows.length);

  const stores = await S.stores();
  write('data/stores.json', JSON.stringify(stores.map(({ n, l, m, s, lat, lng, bld }) => ({ n, l, m, s, lat: +lat.toFixed(6), lng: +lng.toFixed(6), bld }))));
  console.log('상가', stores.length);

  const book = await S.roster();
  write('data/roster.json', JSON.stringify(book));
  const ids = [...new Set(book.map(r => r.id))];
  let done = 0, noBuilding = 0;
  for (const id of ids) {
    const { base, coord } = await S.aptBase(id);
    const building = await S.building(base).catch(() => null);
    if (!building) noBuilding++;
    write(`data/apt/${id}.json`, JSON.stringify({ base, coord, building }));
    if (++done % 50 === 0) console.log(`단지 ${done}/${ids.length}`);
  }
  console.log('단지', ids.length, '· 건축물대장 없음', noBuilding);

  const osm = await S.osmAround(S.OFFICE);
  write('data/office.json', JSON.stringify({ office: S.OFFICE, roads: osm.roads, pois: osm.pois }));
  write('data/meta.json', JSON.stringify({ built: today, from: `${String(months[0]).slice(0, 4)}-${String(months[0]).slice(4)}-01` }));

  // 화면에서 계산에 쓰는 규칙은 서버와 같은 것을 그대로 옮긴다
  const rules = `window.RULES = { HUBS: ${JSON.stringify(S.HUBS)}, BIG: ${S.BIG}, GROUPS: [${S.GROUPS.map(([n, f]) => `[${JSON.stringify(n)}, ${f}]`)}] };\n`;
  write('rules.js', rules);
  let html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8')
    .replace('<script src="app.js">', '<script src="rules.js"></script>\n<script src="static-api.js"></script>\n<script src="app.js">')
    .replace('국토교통부 실거래가 공개자료 기반', `국토교통부 실거래가 공개자료 기반 · ${today} 갱신`);
  const v = Date.now();
  html = html.replace(/(src|href)="(app\.js|static-api\.js|rules\.js|style\.css)"/g, `$1="$2?v=${v}"`);
  write('index.html', html);
  write('.nojekyll', '');

  // 안전 확인: 결과물에 인증키가 있으면 중단
  for (const f of fs.readdirSync(OUT, { recursive: true })) {
    const p = path.join(OUT, f);
    if (fs.statSync(p).isFile() && fs.readFileSync(p).includes(S.KEY)) throw new Error('인증키가 포함된 파일: ' + f);
  }
  console.log('완료');
  process.exit(0);
})().catch(e => { console.error(String(e.message || e).replaceAll(S.KEY, '***')); process.exit(1); });
