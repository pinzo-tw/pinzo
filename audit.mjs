// 暫時的核對：把網站用到的每一種 TDX 資料各抓一次原始內容，供對照官方規格。不更新網站，用完刪除這個分支。
import {mkdir, writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
const AUTH = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const BASE = 'https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/';
const sleep = ms => new Promise(r => setTimeout(r, ms)), day = n => new Date(Date.now() + 288e5 + n * 864e5).toISOString().slice(0, 10);
const r0 = await fetch(AUTH, {method: 'POST', body: new URLSearchParams({grant_type: 'client_credentials',
  client_id: process.env.TDX_CLIENT_ID.trim(), client_secret: process.env.TDX_CLIENT_SECRET.trim()})});
if (!r0.ok) throw Error('登入失敗 ' + r0.status);
const token = (await r0.json()).access_token, log = [];
await mkdir('audit', {recursive: true});
const jobs = [
  ['leg-today', 'AvailableSeatStatus/Train/Leg/TrainDate/' + day(0)], ['od-today', 'AvailableSeatStatus/Train/OD/TrainDate/' + day(0)],
  ['leg-d3', 'AvailableSeatStatus/Train/Leg/TrainDate/' + day(3)], ['od-d3', 'AvailableSeatStatus/Train/OD/TrainDate/' + day(3)],
  ['table-today', 'DailyTimetable/TrainDate/' + day(0)], ['table-d3', 'DailyTimetable/TrainDate/' + day(3)],
  ['free-today', 'DailyFreeSeatingCar/TrainDate/' + day(0)], ['free-d3', 'DailyFreeSeatingCar/TrainDate/' + day(3)],
  ['dates', 'DailyTimetable/TrainDates'], ['station', 'Station'], ['fare', 'ODFare'], ['alert', 'AlertInfo'],
  ['news', 'News', '%24select=NewsID,Title,Language,NewsUrl,PublishTime&%24orderby=PublishTime%20desc&%24top=60&'],
  ['leg-d27', 'AvailableSeatStatus/Train/Leg/TrainDate/' + day(27)]];
for (const [name, path, q = ''] of jobs) {
  const at = new Date().toISOString();
  try {
    const r = await fetch(BASE + path + '?' + q + '%24format=JSON', {headers: {authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(60000)});
    const text = await r.text();
    log.push({name, path, at, status: r.status, bytes: text.length, lastModified: r.headers.get('last-modified')});
    if (r.ok) await writeFile(`audit/${name}.json.gz`, gzipSync(text));
  } catch (e) { log.push({name, path, at, error: e.message}); }
  await sleep(16000);
}
await writeFile('audit/log.json', JSON.stringify(log, null, 1));
console.log(log);
