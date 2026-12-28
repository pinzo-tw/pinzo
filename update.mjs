// 向 TDX 取得高鐵班表與座位狀態，產生 site/ 資料夾。失敗的日期沿用舊資料。
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile, readdir, rename, rm, appendFile} from 'node:fs/promises';

const AUTH = process.env.TDX_AUTH_URL || 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const BASE = process.env.TDX_BASE_URL || 'https://tdx.transportdata.tw/api/basic';
const GAP = Number(process.env.TDX_GAP_MS || 13000); // 免費會員每分鐘最多 5 次
const now = process.env.NOW_MS ? Number(process.env.NOW_MS) : Date.now();
const STATIONS = ['0990','1000','1010','1020','1030','1035','1040','1043','1047','1050','1060','1070'];
const ABC = '0123456789AB';
const code = id => { const i = STATIONS.indexOf(String(id)); if (i < 0) throw Error('未知車站 ' + id); return ABC[i]; };
const tw = ms => new Date(ms + 8 * 3600000).toISOString();
const readJson = async (p, d) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return d; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const config = JSON.parse(await readFile('config.json', 'utf8'));
const days = Math.min(27, Math.max(1, Number(config.days) || 8));
const today = tw(now).slice(0, 10);
const dates = Array.from({length: days}, (_, i) => tw(now + i * 86400000).slice(0, 10));
await mkdir('site/data', {recursive: true});
const state = await readJson('state.json', {});
state.days ||= {};
const month = today.slice(0, 7);
if (state.month !== month) Object.assign(state, {month, calls: 0, bytes: 0});

let token = '', last = 0;
async function call(url, init) {
  const wait = last + GAP - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  return fetch(url, {...init, signal: AbortSignal.timeout(60000)});
}
async function login() {
  const id = process.env.TDX_CLIENT_ID?.trim(), secret = process.env.TDX_CLIENT_SECRET?.trim();
  if (!id || !secret) throw Error('找不到 TDX 密碼。請確認 GitHub 的 Secrets 裡有 TDX_CLIENT_ID 和 TDX_CLIENT_SECRET。');
  const r = await fetch(AUTH, {method: 'POST', signal: AbortSignal.timeout(30000),
    body: new URLSearchParams({grant_type: 'client_credentials', client_id: id, client_secret: secret})});
  if (!r.ok) throw Error('TDX 登入失敗（' + r.status + '）。請確認兩組密碼有沒有貼錯。');
  token = (await r.json()).access_token;
}
async function get(path, select) {
  const url = BASE + path + '?' + (select ? '%24select=' + select + '&' : '') + '%24format=JSON';
  for (let attempt = 0; ; attempt++) {
    const r = await call(url, {headers: {authorization: 'Bearer ' + token}});
    state.calls++;
    const text = await r.text();
    state.bytes += Buffer.byteLength(text);
    if (r.ok) return JSON.parse(text);
    if (attempt < 1 && (r.status === 429 || r.status >= 500)) { await sleep(Math.max(GAP, 1000)); continue; }
    const e = Error('TDX 回應 ' + r.status); e.status = r.status; throw e;
  }
}

const mins = s => { const m = /^(\d\d):(\d\d)/.exec(s || ''); if (!m) throw Error('時間格式錯誤'); return m[1] * 60 + +m[2]; };
async function timetable(day) {
  const rows = await get('/v2/Rail/THSR/DailyTimetable/TrainDate/' + day);
  if (!Array.isArray(rows) || rows.length < 20) throw Error('班表筆數異常');
  let noFree = null;
  try {
    const f = await get('/v2/Rail/THSR/DailyFreeSeatingCar/TrainDate/' + day);
    const listed = f.FreeSeatingCars || [];
    if (listed.length >= rows.length / 2)
      noFree = listed.filter(c => Array.isArray(c.Cars) && !c.Cars.length).map(c => String(c.TrainNo).padStart(4, '0'));
  } catch (e) { console.log(day, '自由座車廂資料略過：' + e.message); }
  return rows.map(r => {
    const stops = [...r.StopTimes].sort((a, b) => a.StopSequence - b.StopSequence);
    const n = String(r.DailyTrainInfo.TrainNo).padStart(4, '0');
    const t = {n, p: stops.map(x => code(x.StationID)).join(''),
      t: stops.map(x => { const d = mins(x.DepartureTime || x.ArrivalTime); return [x.ArrivalTime ? mins(x.ArrivalTime) : d, d]; })};
    // 起站沒有到站時間、終站沒有開車時間，統一成同一個時刻
    t.t[0][0] = t.t[0][1]; t.t.at(-1)[1] = t.t.at(-1)[0];
    if (noFree?.includes(n)) t.free = false;
    return t;
  });
}
const seatCode = x => (/^[OLX]$/.test(x) ? x : 'X');
const source = (d, day) => {
  if (d.TrainDate && d.TrainDate.slice(0, 10) !== day) throw Error('座位資料日期不符');
  const srcMs = Date.parse(d.SrcUpdateTime || d.UpdateTime || '');
  if (!Number.isSafeInteger(srcMs)) throw Error('座位資料沒有更新時間');
  return srcMs;
};
// 只取相鄰兩站的狀態，資料量較小。長區間取途中最差的一段（O 有座、L 有限、X 無座）
async function legSeats(day) {
  const d = await get('/v2/Rail/THSR/AvailableSeatStatus/Train/Leg/TrainDate/' + day, 'TrainNo,StopStations');
  const srcMs = source(d, day), map = new Map(), rank = 'OLX';
  const worse = (a, b) => (rank.indexOf(a) > rank.indexOf(b) ? a : b);
  for (const t of d.AvailableSeats || []) {
    const legs = [...t.StopStations].sort((a, b) => a.StopSequence - b.StopSequence)
      .filter(s => STATIONS.includes(String(s.NextStationID)) && s.NextStationID !== s.StationID);
    const od = {};
    for (let i = 0; i < legs.length; i++) {
      let s = 'O', b = 'O';
      for (let j = i; j < legs.length; j++) {
        if (j > i && legs[j].StationID !== legs[j - 1].NextStationID) throw Error('座位區段不連續');
        s = worse(s, seatCode(legs[j].StandardSeatStatus)); b = worse(b, seatCode(legs[j].BusinessSeatStatus));
        od[code(legs[i].StationID) + code(legs[j].NextStationID)] = s + b;
      }
    }
    map.set(String(t.TrainNo).padStart(4, '0'), od);
  }
  if (map.size < 5 && day !== today) throw Error('座位資料筆數異常');
  return {srcMs, map};
}
async function seats(day) {
  let leg;
  try { leg = await legSeats(day); }
  catch (e) {
    if ([401, 403].includes(e.status)) throw e;
    console.log(day, '改用完整座位資料：' + e.message);
    return fullSeats(day);
  }
  if (process.env.VERIFY === 'true') {
    const full = await fullSeats(day);
    let same = 0, diff = 0;
    for (const [n, od] of full.map) for (const k in od) leg.map.get(n)?.[k] === od[k] ? same++ : diff++;
    checks.push(`核對 ${day}：相同 ${same}、不同 ${diff}（資料時間${full.srcMs === leg.srcMs ? '相同' : '不同'}）`);
  }
  return leg;
}
async function fullSeats(day) {
  const d = await get('/v2/Rail/THSR/AvailableSeatStatus/Train/OD/TrainDate/' + day,
    'TrainNo,OriginStationID,DestinationStationID,StandardSeatStatus,BusinessSeatStatus');
  const srcMs = source(d, day), map = new Map(), ok = seatCode;
  for (const s of d.AvailableSeats || []) {
    const n = String(s.TrainNo).padStart(4, '0');
    if (!map.has(n)) map.set(n, {});
    map.get(n)[code(s.OriginStationID) + code(s.DestinationStationID)] = ok(s.StandardSeatStatus) + ok(s.BusinessSeatStatus);
  }
  return {srcMs, map};
}
function combine(day, table, {srcMs, map}) {
  let count = 0, missing = 0;
  const trains = [];
  for (const t of table) {
    const got = map.get(t.n), od = {};
    if (!got) { missing++; if (t.free === false) continue; }
    // 沒有座位資料的區間一律當作無對號座，寧可少報也不要誤報
    for (let i = 0; i < t.p.length - 1; i++) for (let j = i + 1; j < t.p.length; j++) {
      const k = t.p[i] + t.p[j]; od[k] = got?.[k] || 'XX'; count++;
    }
    trains.push({...t, od});
  }
  if (day !== today && missing > table.length / 2) throw Error('過半班次缺少座位資料');
  if (missing) console.log(day, '缺座位資料的班次', missing);
  return {date: day, srcMs, count, trains};
}
// 未來日期只在 10、16、22 時更新，留 10 分鐘緩衝
function lastSlot(ms) {
  const mid = Date.parse(tw(ms).slice(0, 10) + 'T00:00:00+08:00');
  return [22, 16, 10, -2].map(h => mid + h * 3600000 + 600000).find(x => x <= ms);
}

const problems = [], done = [], checks = [], bytesBefore = state.bytes;
const due = dates.filter(d => d === today || !(state.days[d]?.seatsMs >= lastSlot(now)));
if (due.length) {
  await login();
  for (const day of due) {
    const s = state.days[day] ||= {};
    try {
      // 今明兩天的班表每天更新，較遠的日期每三天更新一次
      const age = s.tableDay ? (Date.parse(today) - Date.parse(s.tableDay)) / 86400000 : 99;
      if (age >= (dates.indexOf(day) < 2 ? 1 : 3)) {
        try { s.table = await timetable(day); s.tableDay = today; }
        catch (e) { if (!s.table) throw e; console.log(day, '沿用舊班表：' + e.message); }
      }
      const out = combine(day, s.table, await seats(day));
      await writeFile("tmp.json", JSON.stringify(out));
      await rename("tmp.json", `site/data/${day}.json`);
      s.seatsMs = now; done.push(day);
    } catch (e) {
      problems.push(day + '：' + e.message);
      if ([401, 403].includes(e.status)) break;
    }
  }
}
// 清掉過期日期，產生網頁
for (const d of Object.keys(state.days)) if (!dates.includes(d)) delete state.days[d];
for (const f of await readdir('site/data')) if (!dates.includes(f.slice(0, 10))) await rm('site/data/' + f);
const ready = (await readdir('site/data')).map(f => f.slice(0, 10)).sort();
const esc = x => String(x).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const news = JSON.parse(await readFile('announcements.json', 'utf8')).announcements
  .filter(a => !a.until || a.until >= today).map(a => ({...a, updated_ms: a.updated_ms ?? Date.parse(a.date + 'T00:00:00+08:00')}));
const banner = news[0] ? `<p class="banner"><strong>${esc(news[0].title)}</strong>　${esc(news[0].body)}</p>` : '';
// TDX 說明請使用者放上平臺標章，下載一次後留用
const badgeFile = 'site/tdxlogo.png';
let badge = await readFile(badgeFile).catch(() => null);
if (!badge) try {
  const r = await fetch(process.env.TDX_LOGO_URL || 'https://tdx.transportdata.tw/images/tdxlogo.png', {signal: AbortSignal.timeout(20000)});
  const b = Buffer.from(await r.arrayBuffer());
  if (r.ok && b.length < 500000 && b.subarray(1, 4).toString() === 'PNG') { await writeFile(badgeFile, b); badge = b; }
} catch { /* 沒有標章時只顯示文字 */ }
if (!badge) console.log('TDX 標章下載失敗，先只顯示文字');
const contact = String(config.contact || '').trim();
let html = (await readFile('template.html', 'utf8')).replace('__DATES__', ready.join(',')).replace('__YEAR__', today.slice(0, 4))
  .replace('__BANNER__', () => banner)
  .replace('__BADGE__', badge ? '<img src="tdxlogo.png" alt="TDX 運輸資料流通服務">' : '')
  .replace('__CONTACT__', () => contact ? `<p>問題回報：<a href="mailto:${esc(contact)}">${esc(contact)}</a></p>` : '');
const hash = tag => 'sha256-' + createHash('sha256').update(html.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1]).digest('base64');
html = html.replace('__SCRIPT_HASH__', hash('script')).replace('__STYLE_HASH__', hash('style'));
await writeFile('site/index.html', html);
await writeFile('site/announcements.json', JSON.stringify({announcements: news}));
await writeFile('state.json', JSON.stringify(state));

const report = [`更新成功：${done.join('、') || '無'}`, `可查日期：${ready.join('、') || '無'}`,
  `本月已向 TDX 要資料 ${state.calls} 次，共 ${(state.bytes / 1048576).toFixed(1)} MB（實際扣點以 TDX 會員中心為準）`,
  `這次用了 ${((state.bytes - bytesBefore) / 1048576).toFixed(2)} MB`, ...checks,
  ...problems.map(p => '失敗　' + p)].join('\n');
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report.replaceAll('\n', '\n\n') + '\n');
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready.length > 0}\nfailed=${problems.length > 0}\n`);
