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
    let r, text;
    try { r = await call(url, {headers: {authorization: 'Bearer ' + token}}); state.calls++; text = await r.text(); }
    catch (e) { if (attempt < 1) continue; throw Error('連不上 TDX（' + e.message + '）'); }
    state.bytes += Buffer.byteLength(text);
    if (r.ok) return JSON.parse(text);
    if (attempt < 1 && (r.status === 429 || r.status >= 500)) { await sleep(Math.max(GAP, 1000)); continue; }
    const e = Error('TDX 回應 ' + r.status); e.status = r.status; throw e;
  }
}

const mins = s => { const m = /^(\d\d):(\d\d)/.exec(s || ''); if (!m) throw Error('時間格式錯誤'); return m[1] * 60 + +m[2]; };
// 每班車有沒有自由座車廂：{車次: 1 有、0 沒有}。資料明顯不完整時當作拿不到
async function freeCars(day, total) {
  const f = await get('/v2/Rail/THSR/DailyFreeSeatingCar/TrainDate/' + day);
  const listed = (Array.isArray(f?.FreeSeatingCars) ? f.FreeSeatingCars : []).filter(c => c?.TrainNo && Array.isArray(c.Cars));
  if (listed.length < total / 2) throw Error(`只列出 ${listed.length} 班，班表有 ${total} 班`);
  return Object.fromEntries(listed.map(c => [String(c.TrainNo).padStart(4, '0'), c.Cars.length ? 1 : 0]));
}
async function timetable(day) {
  const rows = await get('/v2/Rail/THSR/DailyTimetable/TrainDate/' + day);
  if (!Array.isArray(rows) || rows.length < 20) throw Error('班表筆數異常');
  return rows.map(r => {
    const stops = [...r.StopTimes].sort((a, b) => a.StopSequence - b.StopSequence);
    const n = String(r.DailyTrainInfo.TrainNo).padStart(4, '0');
    const t = {n, p: stops.map(x => code(x.StationID)).join(''),
      t: stops.map(x => { const d = mins(x.DepartureTime || x.ArrivalTime); return [x.ArrivalTime ? mins(x.ArrivalTime) : d, d]; })};
    // 起站沒有到站時間、終站沒有開車時間，統一成同一個時刻
    t.t[0][0] = t.t[0][1]; t.t.at(-1)[1] = t.t.at(-1)[0];
    // 過了午夜的時間算在同一個營運日，往後加 24 小時
    let last = -1;
    for (const x of t.t) for (const k of [0, 1]) { if (x[k] < last - 720) x[k] += 1440; last = x[k]; }
    return t;
  }).filter(t => {
    // 個別班次時間有誤就略過那一班，不影響整天
    const good = t.t.length > 1 && t.t[0][0] < 1440 && t.t.every(([a, d], i) => d >= a && d - a < 60 && d < 1740 && (!i || a > t.t[i - 1][1]));
    if (!good) console.log(day, '略過時間有誤的班次', t.n);
    return good;
  });
}
const seatCode = x => (/^[OLX]$/.test(x) ? x : '?');   // ? 是缺資料，網站會標「暫無座位資料」
const source = (d, day) => {
  if (d.TrainDate && d.TrainDate.slice(0, 10) !== day) throw Error('座位資料日期不符');
  const srcMs = Date.parse(d.SrcUpdateTime || d.UpdateTime || '');
  if (!Number.isSafeInteger(srcMs)) throw Error('座位資料沒有更新時間');
  return srcMs;
};
// 只取相鄰兩站的狀態，資料量較小。長區間取途中最差的一段（O 有座、L 有限、X 無座）
async function legSeats(day) {
  const d = await get('/v2/Rail/THSR/AvailableSeatStatus/Train/Leg/TrainDate/' + day, 'TrainNo,StopStations');
  const srcMs = source(d, day), map = new Map(), rank = 'OL?X';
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
    if (!got) missing++;
    // 沒有座位資料的區間標成 ??，不拿來排座位，也不說成賣完
    for (let i = 0; i < t.p.length - 1; i++) for (let j = i + 1; j < t.p.length; j++) {
      const k = t.p[i] + t.p[j]; od[k] = got?.[k] || '??'; count++;
    }
    trains.push({...t, od});
  }
  if (day !== today && missing > table.length / 2) throw Error('過半班次缺少座位資料');
  if (missing) console.log(day, '缺座位資料的班次', missing);
  return {date: day, srcMs, count, trains};
}
// 未來日期只在 10、16、22 時更新，留 10 分鐘緩衝
function lastTen(ms) {
  const x = Date.parse(tw(ms).slice(0, 10) + 'T10:10:00+08:00');
  return x <= ms ? x : x - 86400000;
}
function lastSlot(ms) {
  const mid = Date.parse(tw(ms).slice(0, 10) + 'T00:00:00+08:00');
  return [22, 16, 10, -2].map(h => mid + h * 3600000 + 600000).find(x => x <= ms);
}

// 有中間人即時抓票況時，固定更新只當備援：今天每 3 小時、其他日期每天一次，把 TDX 點數留給用戶查詢
const relay = String(config.relay || '').trim();
if (relay && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,200}\/exec$/.test(relay)) throw Error('config.json 的 relay 不是 Google 中間人網址');
let urgent = false;
const problems = [], done = [], checks = [], bytesBefore = state.bytes;
const due = dates.filter(d => { const got = state.days[d]?.seatsMs; return d === today ? !(relay && now - got < 170 * 60000) : !(got >= (relay ? lastTen(now) : lastSlot(now))); });
// 高鐵即時營運狀態：空白是正常，▲ 是異常，X 是全線停駛。看不懂的狀態只通知，不顯示在網站上
async function checkAlert() {
  const rows = await get('/v2/Rail/THSR/AlertInfo');
  if (!Array.isArray(rows)) throw Error('格式和預期不同');
  const clean = x => String(x ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  let worst = null;
  const rank = {unknown: 1, warn: 2, stop: 3};
  for (const a of rows) {
    const status = clean(a?.Status), title = clean(a?.Title).slice(0, 60), text = clean(a?.Description).slice(0, 300), end = Date.parse(a?.EndTime || '');
    if (!status || /正常/.test(status) || end < now) continue;
    const level = /[XxＸ✕╳]|全線停/.test(status) ? 'stop' : /[▲△]|異常/.test(status) ? 'warn' : 'unknown';
    if (!worst || rank[level] > rank[worst.level]) worst = {level, status: status.slice(0, 20), title, text, since: tw(Date.parse(a.OccuredTime || a.StartTime || a.PublishTime || '') || now).slice(0, 16).replace('T', ' ')};
  }
  return worst;
}
if (due.length || relay) {
  await login();
  try { state.alert = await checkAlert(); state.alertMs = now; }
  catch (e) {
    console.log('高鐵營運狀態拿不到：' + e.message);
    // 暫時拿不到就沿用，超過 6 小時不再顯示舊的異常
    if (!(now - state.alertMs < 6 * 3600000)) state.alert = null;
  }
  // 今天沒有重新抓座位時，營運異常的標記仍要更新
  if (!due.includes(today)) {
    const file = `site/data/${today}.json`, d = await readJson(file, null), level = ['warn', 'stop'].includes(state.alert?.level) ? state.alert.level : undefined;
    if (d && d.alert !== level) await writeFile(file, JSON.stringify({...d, alert: level}));
  }
  for (const day of due) {
    const s = state.days[day] ||= {};
    try {
      // 今明兩天的班表每天更新，較遠的日期每三天更新一次
      const age = s.tableDay ? (Date.parse(today) - Date.parse(s.tableDay)) / 86400000 : 99;
      if (age >= (dates.indexOf(day) < 2 ? 1 : 3)) {
        try { s.table = await timetable(day); s.tableDay = today; }
        catch (e) { if (!s.table) throw e; console.log(day, '沿用舊班表：' + e.message); }
      }
      // 自由座資料和班表同樣頻率更新。拿不到就沿用上次的，一天最多試 3 次
      const freeAge = s.freeDay ? (Date.parse(today) - Date.parse(s.freeDay)) / 86400000 : 99;
      if (s.freeTryDay !== today) { s.freeTryDay = today; s.freeTries = 0; }
      if (freeAge >= (dates.indexOf(day) < 2 ? 1 : 3) && s.freeTries < 3) {
        s.freeTries++;
        try { s.free = await freeCars(day, s.table.length); s.freeDay = today; s.freeError = ''; }
        catch (e) {
          if ([401, 403].includes(e.status)) throw e;
          s.freeError = e.message; console.log(day, '自由座資料拿不到' + (s.free ? '，沿用上次的' : '') + '：' + e.message);
        }
      }
      const seat = await seats(day);
      // 座位資料出現班表沒有的車次（例如臨時加班車），就重新取得班表
      const known = new Set(s.table.map(t => t.n));
      if (s.tableDay !== today && [...seat.map.keys()].some(n => !known.has(n))) {
        try { s.table = await timetable(day); s.tableDay = today; console.log(day, '發現新車次，已更新班表'); }
        catch (e) { console.log(day, '新車次的班表暫時拿不到：' + e.message); }
      }
      // 只有今天的班次會受目前的異常影響
      const alert = day === today && ['warn', 'stop'].includes(state.alert?.level) ? {alert: state.alert.level} : {};
      const out = combine(day, s.table.map(({free, ...t}) => s.free?.[t.n] === 0 ? {...t, free: false} : t), seat);
      await writeFile("tmp.json", JSON.stringify({...out, ...alert}));
      await rename("tmp.json", `site/data/${day}.json`);
      s.seatsMs = now; done.push(day);
    } catch (e) {
      problems.push(day + '：' + e.message);
      if ([401, 403].includes(e.status)) { urgent = true; break; }
    }
  }
}
// 票價寫在 template.html 裡，每週和 TDX 的高鐵票價核對一次，不一樣就通知（不會自動改價格）
let fareAlert = false;
async function checkFares() {
  const page = await readFile('template.html', 'utf8');
  const main = JSON.parse(/const F=(\[\[.*?\]\]);/.exec(page)[1]), free = JSON.parse(/const unreserved=(\[\[.*?\]\]);/.exec(page)[1]);
  const rows = await get('/v2/Rail/THSR/ODFare');
  if (!Array.isArray(rows)) throw Error('格式和預期不同');
  const names = ['標準座', '商務座', '自由座'], seen = new Set(), diff = [];
  for (const r of rows) {
    const x = STATIONS.indexOf(String(r.OriginStationID)), y = STATIONS.indexOf(String(r.DestinationStationID));
    if (x < 0 || y < 0 || x === y) continue;
    const lo = Math.min(x, y), hi = Math.max(x, y), ours = [main[hi][lo], main[lo][hi], free[hi][lo]];
    for (const f of r.Fares || []) {
      // 只看單程票（1）、成人（1）；座位 1 標準、2 商務、3 自由
      const c = f.CabinClass - 1, price = Number(f.Price);
      if (f.TicketType !== 1 || f.FareClass !== 1 || !names[c] || !(price > 0) || !ours[c]) continue;
      const key = `${lo}-${hi}-${c}`;
      seen.add(key);
      const text = `${r.OriginStationName?.Zh_tw || r.OriginStationID}—${r.DestinationStationName?.Zh_tw || r.DestinationStationID} ${names[c]}：網站 ${ours[c]} 元、TDX ${price} 元`;
      if (price !== ours[c] && !diff.some(d => d.key === key)) diff.push({key, text});
    }
  }
  // 66 組車站 × 3 種座位，扣掉不賣商務座的 3 組，共 195 個票價
  if (seen.size < 195) throw Error(`只對到 ${seen.size} 個票價，應該有 195 個`);
  return diff.map(d => d.text);
}
if (token && !urgent) {
  const age = day => day ? (Date.parse(today) - Date.parse(day)) / 86400000 : 99;
  // 成功後隔 7 天再查；失敗就隔天再試
  if (age(state.fareDay) >= 7 && age(state.fareTry) >= 1) {
    state.fareTry = today;
    try {
      state.fareDiff = await checkFares(); state.fareDay = today;
      fareAlert = state.fareDiff.length > 0;
    } catch (e) {
      console.log('票價核對沒有完成：' + e.message);
      // 連續兩週都無法核對，也要通知
      state.fareSince ||= today;
      if (age(state.fareDay || state.fareSince) >= 14) { fareAlert = true; state.fareSince = state.fareDay = today; state.fareDiff = ['已經兩週無法和 TDX 核對票價：' + e.message]; }
    }
  }
}
// 自由座異常：很多班車沒有自由座（例如連假改成全車對號座），或一直拿不到資料。同一種情況 3 天內只通知一次
const freeNotes = [], freeKinds = new Set();
for (const day of dates) {
  const s = state.days[day];
  if (!s?.table) continue;
  const none = s.table.filter(t => s.free?.[t.n] === 0).length, unknown = s.free ? s.table.filter(t => !(t.n in s.free)).length : 0;
  if (none >= Math.max(10, s.table.length * .2)) { freeNotes.push(`${day}：${s.table.length} 班車中有 ${none} 班沒有自由座，網站已自動不推薦這些車的自由座`); freeKinds.add('none'); }
  if (unknown >= Math.max(10, s.table.length * .2)) { freeNotes.push(`${day}：有 ${unknown} 班車查不到有沒有自由座，網站先當作有`); freeKinds.add('unknown'); }
  if (s.freeError && s.freeTries >= 3) { freeNotes.push(`${day}：試了 3 次都拿不到自由座資料，` + (s.free ? `先沿用 ${s.freeDay} 的資料` : '網站先當作每班都有自由座') + `（${s.freeError}）`); freeKinds.add('error'); }
}
state.freeTold ||= {};
let freeAlert = false;
for (const k of freeKinds) if (!state.freeTold[k] || Date.parse(today) - Date.parse(state.freeTold[k]) >= 3 * 86400000) { state.freeTold[k] = today; freeAlert = true; }
const freeNote = freeNotes.length ? '自由座需要確認：\n' + freeNotes.join('\n') : '自由座檢查：正常';
// 每天看一次高鐵最新消息，挑出可能影響網站的標題，交給 Google 監控寄信。不會自動改網站
const NEWS_WORDS = /自由座|對號座|票價|漲價|加開|增開|停駛|停運|疏運|時刻表|班次|退票|運送契約|分段|出軌|地震|颱風|事故|異常|中斷|延誤/;
async function newsTitles() {
  const rows = await get('/v2/Rail/THSR/News', 'NewsID,Title,Language,NewsUrl,PublishTime&%24orderby=PublishTime%20desc&%24top=60');
  if (!Array.isArray(rows)) throw Error('格式和預期不同');
  const seen = new Set(), oldest = now - 14 * 86400000;
  return rows.map(n => ({title: String(n?.Title || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120), ms: Date.parse(n?.PublishTime || ''),
    url: /^https:\/\/([\w-]+\.)?thsrc\.com\.tw\/[^\s"<>]*$/.test(n?.NewsUrl || '') ? n.NewsUrl : ''}))
    .filter(n => n.ms >= oldest && NEWS_WORDS.test(n.title) && !seen.has(n.title) && seen.add(n.title))
    .slice(0, 20).map(n => ({date: tw(n.ms).slice(0, 10), title: n.title, url: n.url}));
}
if (token && !urgent && state.newsDay !== today) {
  if (state.newsTryDay !== today) { state.newsTryDay = today; state.newsTries = 0; }
  if (state.newsTries++ < 3) try { state.news = await newsTitles(); state.newsDay = today; }
  catch (e) { console.log('高鐵最新消息拿不到：' + e.message); }
}
const newsNote = state.newsDay ? `高鐵最新消息 ${state.newsDay}：近 14 天有 ${state.news.length} 則可能相關` : '高鐵最新消息：還沒有成功取得過';
// 定時更新這個月的估算點數（1,500 次 1 點、150 MB 1 點）。用到八成就標記月份，由 Google 監控寄信。網站上不公開數字
const used = state.calls / 1500 + state.bytes / 150e6, share = Number(config.points) > 0 ? Number(config.points) : 2.1;
await writeFile('site/status.json', JSON.stringify({near: used >= share * .8 ? month : '', newsDay: state.newsDay || '', news: state.news || [], alert: state.alert || null}));
const alertNote = state.alert ? `高鐵營運狀態：${state.alert.status}　${state.alert.title}` : '高鐵營運狀態：' + (now - state.alertMs < 3600000 ? '正常' : '不明');
const fareNote = !state.fareDay ? '票價核對：還沒有成功核對過' : state.fareDiff.length
  ? `票價核對 ${state.fareDay}：有 ${state.fareDiff.length} 項需要確認\n` + state.fareDiff.slice(0, 10).join('\n')
  : `票價核對 ${state.fareDay}：全部相同`;
// 偶爾一次失敗不寄信。今天的資料超過 3 小時沒更新，或帳號、額度有問題時才通知
if (problems.length && !(now - (state.days[today]?.seatsMs ?? 0) < (relay ? 6 : 3) * 3600000)) urgent = true;
// 清掉過期日期，產生網頁
for (const d of Object.keys(state.days)) if (!dates.includes(d)) delete state.days[d];
for (const f of await readdir('site/data')) if (!dates.includes(f.slice(0, 10))) await rm('site/data/' + f);
const ready = (await readdir('site/data')).map(f => f.slice(0, 10)).sort();
const esc = x => String(x).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const news = JSON.parse(await readFile('announcements.json', 'utf8')).announcements
  .filter(a => !a.until || a.until >= today).map(a => ({...a, updated_ms: a.updated_ms ?? Date.parse(a.date + 'T00:00:00+08:00')}));
const trouble = ['warn', 'stop'].includes(state.alert?.level) ? [{title: state.alert.level === 'stop' ? '高鐵全線停駛' : '高鐵營運異常',
  body: (state.alert.title ? state.alert.title.replace(/[。，]+$/, '') + '。' : '') + (state.alert.level === 'stop' ? '今天的班次暫不顯示' : '票況可能停在異常之前') + '，請先看高鐵公告。'}] : [];
const banner = [...trouble, ...news].map(n => `<p class="banner"><strong>${esc(n.title)}</strong>　${esc(n.body)}</p>`).join('');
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
// 意見回饋只接受 Google 表單，人次統計只接受 GoatCounter 代號。留空就不顯示、不統計
const form = String(config.feedback || '').trim(), counter = String(config.counter || '').trim();
if (form && !/^https:\/\/(docs\.google\.com\/forms\/|forms\.gle\/)[\w\-\/?=&.]+$/.test(form)) throw Error('config.json 的 feedback 不是 Google 表單網址');
if (counter && !/^[a-z0-9-]{2,50}$/.test(counter)) throw Error('config.json 的 counter 代號格式不對');
const countUrl = counter ? `https://${counter}.goatcounter.com/count` : '';
const formLink = text => `<a href="${esc(form)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const sourceTimes = [], spans = [];
for (const d of ready) {
  const x = JSON.parse(await readFile(`site/data/${d}.json`, 'utf8'));
  sourceTimes.push(d + '=' + x.srcMs);
  // 時間選單用：最早開車、最晚起站開車、最晚開車、最晚抵達
  const starts = x.trains.map(t => t.t[0][1]);
  if (starts.length) spans.push(`${d}=${Math.min(...starts)}-${Math.max(...starts)}-${Math.max(...x.trains.map(t => t.t.at(-2)[1]))}-${Math.max(...x.trains.map(t => t.t.at(-1)[0]))}`);
}
let html = (await readFile('template.html', 'utf8')).replace('__DATES__', ready.join(',')).replace('__SRC__', sourceTimes.join(',')).replace('__BUILT__', now).replace('__SPAN__', spans.join(',')).replace('__YEAR__', today.slice(0, 4))
  .replaceAll('__BANNER__', () => banner)
  .replaceAll('__BADGE__', badge ? '<img src="tdxlogo.png" alt="TDX 運輸資料流通服務">' : '')
  .replace('__COUNT_SRC__', countUrl && ' ' + countUrl).replace('__COUNT__', countUrl)
  .replaceAll('__STATS__', counter ? '本站用 GoatCounter 統計使用次數，只會看到大概的裝置類型和地區。它不使用 Cookie，也不儲存 IP 位址，不會記錄你查了哪些班次。' : '')
  .replace('__FEEDBACK__', () => form ? formLink('意見回饋') : '')
  .replace('__RELAY_SRC__', relay && ' https://script.google.com https://script.googleusercontent.com').replace('__RELAY__', relay)
  .replace('__RELAY_NOTE__', relay ? '查詢時會把你選的日期（不含車站、時段和人數）傳到本站放在 Google 的程式，用來取得最新票況。' : '')
  .replace('__FRESH__', relay ? '查詢時會取得最新票況。連不上時改用備援資料：當天約每 3 小時更新，其他日期每天更新一次。' : '當天的票況每小時更新，其他日期每天更新 3 次。')
  .replace('__CONTACT__', () => contact ? `<p>問題回報：<a href="mailto:${esc(contact)}">${esc(contact)}</a></p>` : '');
const hash = tag => 'sha256-' + createHash('sha256').update(html.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1]).digest('base64');
html = html.replace('__SCRIPT_HASH__', hash('script')).replace('__STYLE_HASH__', hash('style'));
await writeFile('site/index.html', html);
await writeFile('site/icon.svg', await readFile('icon.svg'));
await writeFile('site/share.png', await readFile('share.png'));   // 分享到 LINE 等軟體時的預覽圖
await writeFile('state.json', JSON.stringify(state));

const report = [`更新成功：${done.join('、') || '無'}`, `可查日期：${ready.join('、') || '無'}`,
  `本月已向 TDX 要資料 ${state.calls} 次，共 ${(state.bytes / 1048576).toFixed(1)} MB，估算 ${used.toFixed(2)} 點，上限 ${share} 點（實際扣點以 TDX 會員中心為準）`,
  `這次用了 ${((state.bytes - bytesBefore) / 1048576).toFixed(2)} MB`, ...checks, fareNote, freeNote, newsNote, alertNote,
  ...problems.map(p => '失敗　' + p)].join('\n');
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report.replaceAll('\n', '\n\n') + '\n');
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready.length > 0}\nfailed=${urgent || fareAlert || freeAlert}\n`);
