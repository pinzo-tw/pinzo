// 暫時的量測：TDX 多久更新一次「明天以後」的座位。只讀取和記錄，不更新網站。量完就刪除這個分支。
import {appendFile} from 'node:fs/promises';
const AUTH = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const BASE = 'https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/AvailableSeatStatus/Train/Leg/TrainDate/';
// 用法：node measure.mjs probe|window|full。日期都從開始那天算起：明天或後天、6 天後、今天
const [,, mode] = process.argv, STEP = 300000, plus = n => new Date(Date.now() + 288e5 + n * 864e5).toISOString().slice(0, 10);
const TODAY = plus(0), NEAR = process.env.NEAR || plus(1), FAR = process.env.FAR || plus(6), sleep = ms => new Promise(r => setTimeout(r, ms));
const tw = ms => new Date(ms + 288e5).toISOString().slice(0, 19);
let token = '', calls = 0, bytes = 0, prev = {};
async function login() {
  const r = await fetch(AUTH, {method: 'POST', signal: AbortSignal.timeout(30000), body: new URLSearchParams({grant_type: 'client_credentials',
    client_id: process.env.TDX_CLIENT_ID.trim(), client_secret: process.env.TDX_CLIENT_SECRET.trim()})});
  if (!r.ok) throw Error('登入失敗 ' + r.status);
  token = (await r.json()).access_token;
}
async function sample(day, small) {
  const at = Date.now();
  try {
    if (!token) await login();
    const r = await fetch(BASE + day + '?%24select=TrainNo,StopStations' + (small ? '&%24top=1' : '') + '&%24format=JSON',
      {headers: {authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(60000)});
    calls++;
    const text = await r.text(); bytes += Buffer.byteLength(text);
    if (r.status === 401) token = '';
    if (!r.ok) throw Error('回應 ' + r.status);
    const d = JSON.parse(text), row = {at: tw(at), day, small: !!small, src: d.SrcUpdateTime, upd: d.UpdateTime, bytes: text.length, wire: r.headers.get('content-length'), enc: r.headers.get('content-encoding')};
    let diff = '';
    if (!row.src) console.log(row.at, day, '缺少來源時間');
    if (!small) {
      const cur = {};
      for (const t of d.AvailableSeats || []) for (const s of t.StopStations) if (s.NextStationID && s.NextStationID !== s.StationID) cur[t.TrainNo + ':' + s.StationID] = s.StandardSeatStatus + s.BusinessSeatStatus;
      row.legs = Object.keys(cur).length; row.seats = cur;
      if (prev[day]) diff = '變動 ' + Object.keys(cur).filter(k => prev[day][k] !== cur[k]).length + '/' + row.legs;
      prev[day] = cur;
    }
    await appendFile('samples.jsonl', JSON.stringify(row) + '\n');
    console.log(row.at, day, small ? '小' : '全', '來源', row.src, '平台', row.upd, row.bytes, 'B 傳輸', row.wire, row.enc, diff);
  } catch (e) { console.log(tw(at), day, '失敗', e.message); await appendFile('samples.jsonl', JSON.stringify({at: tw(at), day, small: !!small, error: e.message}) + '\n'); }
}
if (mode === 'probe') {
  await sample(NEAR, true); await sleep(13000); await sample(NEAR); await sleep(13000); await sample(FAR);
} else {
  const end = Date.now() + 290 * 60000;
  for (;;) {
    const next = Math.floor((Date.now() - 120000) / STEP) * STEP + STEP + 120000;   // 每 5 分鐘一格，整點後 2 分
    if (next > end) break;
    await sleep(next - Date.now());
    const slot = Math.floor((next - 120000) / STEP);
    if (slot % 3 === 0) await sample(NEAR);
    else if (slot % 12 === 1) await sample(FAR);
    else if (slot % 12 === 2 && plus(0) === TODAY) await sample(TODAY);
  }
}
console.log(`共 ${calls} 次，${(bytes / 1e6).toFixed(2)} MB`);
