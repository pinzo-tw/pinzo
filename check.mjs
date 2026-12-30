// 上線前的自動檢查：用假資料產生網站，再用 Chrome 和 Safari 核心，
// 以各種螢幕寬度和字體大小實際操作一遍。有重疊、切字或功能故障就擋下來。
// 用法：node check.mjs [chromium,webkit]
import http from 'node:http';
import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
const playwright = createRequire(import.meta.url)('playwright');

const ENGINES = (process.argv[2] || 'chromium,webkit').split(',');
const NAMES = {chromium: 'Chrome 核心', webkit: 'Safari 核心'};
const PHONES = [320, 360, 375, 390, 402, 430], PHONE_ZOOM = [1, 1.15, 1.25, 1.33, 1.4, 1.5, 2];
const WIDE = [[820, 1], [768, 1], [768, 1.15], [1280, 1], [1280, 1.15]];

// ---- 假的 TDX：虛構班次，座位狀態刻意混合有座、有限、無座 ----
const ST = ['0990','1000','1010','1020','1030','1035','1040','1043','1047','1050','1060','1070'];
const AT = [0, 10, 18, 31, 44, 57, 73, 85, 95, 106, 122, 145];
const hm = m => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
// 每個字代表相鄰兩站：前半標準座、後半商務座
const SEATS = [['OOOOOOOOOOO','OOOOOOOOOOO'], ['LLLLLLLLLLL','XXXXXXXXXXX'], ['OOOOOXXXXXX','LLLLLLLLLLL'], ['OOOXXXXLLLL','XXXXXXXXXXX'],
  ['XXXXXXLLLLL','LLXXXXXXXXX'], ['LLXXXXXXLLL','XXXXXXXXXXX'], ['XXXXXXXXXXX','XXXXXXXXXXX'], ['XXXXXXXXXXX','OOOXXXXXOOO']];
const trains = [];
for (let i = 0; i < 48; i++) for (const south of [true, false]) {
  const start = 360 + i * 20, order = south ? ST : [...ST].reverse(), at = south ? AT : AT.map(m => 145 - m).reverse();
  trains.push({no: String((south ? 101 : 102) + i * 2).padStart(4, '0'), start, order, at, seats: SEATS[i % SEATS.length]});
}
function tdx(q, r) {
  const path = new URL(q.url, 'http://x').pathname, day = path.slice(-10);
  const send = o => { r.writeHead(200, {'content-type': 'application/json'}); r.end(JSON.stringify(o)); };
  if (path === '/token') return send({access_token: 'test'});
  if (path === '/logo') return r.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  if (path.includes('DailyTimetable')) return send(trains.map(t => ({TrainDate: day, DailyTrainInfo: {TrainNo: t.no},
    StopTimes: t.order.map((id, i) => ({StopSequence: i + 1, StationID: id, ArrivalTime: i ? hm(t.start + t.at[i] - 1) : null, DepartureTime: hm(t.start + t.at[i])}))})));
  if (path.includes('FreeSeating')) return send({FreeSeatingCars: trains.map(t => ({TrainNo: t.no, Cars: NO_FREE.includes(t.no) ? [] : [10, 11, 12]}))});
  if (path.includes('Train/Leg')) return send({TrainDate: day, SrcUpdateTime: new Date(Date.now() - 28 * 60000).toISOString(),
    AvailableSeats: trains.filter(t => !NO_DATA.includes(t.no)).map(t => ({TrainNo: t.no, StopStations: t.order.slice(0, -1).map((id, i) => ({StopSequence: i + 1, StationID: id, NextStationID: t.order[i + 1],
      StandardSeatStatus: t.seats[0][i], BusinessSeatStatus: t.seats[1][i]}))}))});
  r.writeHead(404); r.end();
}
const listen = handler => new Promise(ok => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => ok([s, `http://127.0.0.1:${s.address().port}`])); });

// 0141、0142 缺座位資料；0143、0144 缺座位資料又沒有自由座
const NO_DATA = ['0141', '0142', '0143', '0144'], NO_FREE = ['0143', '0144'];

// ---- 用真正的更新程式產生網站 ----
const root = await mkdtemp(join(tmpdir(), 'pinzo-'));
for (const f of ['update.mjs', 'template.html', 'config.json', 'announcements.json', 'icon.svg', 'share.png']) await cp(f, join(root, f));
const [fake, fakeUrl] = await listen(tdx);
await new Promise((ok, no) => spawn(process.execPath, ['update.mjs'], {cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
  env: {PATH: process.env.PATH, TDX_AUTH_URL: fakeUrl + '/token', TDX_BASE_URL: fakeUrl, TDX_LOGO_URL: fakeUrl + '/logo', TDX_GAP_MS: '1', TDX_CLIENT_ID: 'test', TDX_CLIENT_SECRET: 'test'}})
  .on('exit', c => c ? no(Error('更新程式無法產生網站')) : ok()));
fake.close();
// ---- 網站上的座位資料要和假 TDX 給的一致：途中有一段沒票就是沒票，其次是快賣完 ----
{
  const ABC = '0123456789AB', dir = join(root, 'site', 'data'), file = (await readdir(dir)).filter(f => /^20.*json$/.test(f)).sort()[1];
  const made = JSON.parse(await readFile(join(dir, file), 'utf8')).trains; let bad = made.length === trains.length ? '' : '班次數量不同';
  for (const t of trains) {
    const got = made.find(x => x.n === t.no), at = t.order.map(id => ABC[ST.indexOf(id)]);
    for (let i = 0; i < 11 && !bad; i++) for (let j = i + 1; j < 12; j++) {
      const want = t.seats.map(s => NO_DATA.includes(t.no) ? '?' : [...'XLO'].find(x => s.slice(i, j).includes(x))).join('');
      if (got?.od[at[i] + at[j]] !== want) { bad = `${t.no} 次 ${at[i]}→${at[j]} 應該是 ${want}，網站是 ${got?.od[at[i] + at[j]]}`; break; }
    }
  }
  if (bad) { console.log('座位資料換算錯誤：' + bad); if (process.env.GITHUB_ACTIONS) console.log('::error::座位資料換算錯誤，網站維持上一版'); process.exit(1); }
}
const TYPES = {html: 'text/html; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png'};
const [web, url] = await listen(async (q, r) => {
  let p = new URL(q.url, 'http://x').pathname; if (p === '/') p = '/index.html';
  try { const body = await readFile(join(root, 'site', p.replaceAll('..', ''))); r.writeHead(200, {'content-type': TYPES[p.split('.').pop()] || 'text/plain'}); r.end(body); }
  catch { r.writeHead(404); r.end(); }
});

// ---- 搜尋、AI 和聊天軟體不執行程式，只讀原始檔：說明、簡介和預覽圖都要直接在裡面 ----
{
  const raw = await (await fetch(url + '/')).text(), bad = [];
  const text = raw.replace(/<(script|style)>[\s\S]*?<\/\1>/g, '');
  for (const t of ['拼座是什麼？', '什麼時候用得到？', '有什麼限制？']) if (!text.includes(t)) bad.push('原始檔沒有「' + t + '」');
  const meta = n => raw.match(new RegExp(`<meta (?:name|property)="${n}" content="([^"]+)"`))?.[1] || '';
  if (!meta('description') || meta('description') !== meta('og:description')) bad.push('搜尋簡介和分享簡介不同');
  if (meta('google-site-verification') !== 'm0_hUfvQbyKnccN_QzXAa_0J69_1AwkdQsdas1F_nfU') bad.push('Google 擁有權驗證碼不見了或被改過');
  const pic = await fetch(url + '/' + meta('og:image').split('/').pop()), b = Buffer.from(await pic.arrayBuffer());
  if (!meta('og:image').startsWith(meta('og:url')) || !pic.ok || b.subarray(1, 4).toString() !== 'PNG' || b.readUInt32BE(16) !== 1200 || b.readUInt32BE(20) !== 630) bad.push('分享預覽圖不存在或尺寸不對');
  if (bad.length) { console.log('給搜尋和分享用的內容有問題：' + bad.join('、')); if (process.env.GITHUB_ACTIONS) console.log('::error::給搜尋和分享用的內容有問題，網站維持上一版'); process.exit(1); }
}

// ---- 在網頁裡執行：放大字體、找出版面問題 ----
// 和 Android 手機在 App 內放大文字的方式相同：只有文字變大，欄位和間距不變。改的是樣式表，之後才出現的內容也會一起放大
function enlarge(ratio) {
  if (window.enlarged) return; window.enlarged = true;
  const walk = rules => { for (const r of rules) {
    if (r.cssRules && !r.style) walk(r.cssRules);
    // --value、--name、--label 是查詢區的字級變數，也要一起放大
    for (const k of ['font-size', '--value', '--name', '--label']) { const v = r.style?.getPropertyValue(k); if (v) r.style.setProperty(k, v.replace(/(\d*\.?\d+)(rem|px|vw|vh|dvh)/g, (all, n, unit) => n * ratio + unit), r.style.getPropertyPriority(k)); }
  } };
  for (const sheet of document.styleSheets) walk(sheet.cssRules);
  dispatchEvent(new Event('resize'));
}
function inspect(width) {
  const bad = new Set(), seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = e => e.id || String(e.className).split(' ')[0] || e.tagName.toLowerCase();
  for (const e of document.querySelectorAll('button,#mode span,.amount,.badge,.number,.timing,.legFare,.places,.compact'))
    if (seen(e) && e.clientWidth && e.scrollWidth > e.clientWidth + 2) bad.add('文字超出：' + label(e));
  const cross = (box, parts) => {
    for (const b of document.querySelectorAll(box)) {
      const a = [...b.querySelectorAll(parts)].filter(seen).map(e => { const g = document.createRange(); g.selectNodeContents(e); return [e, g.getBoundingClientRect()]; });
      a.forEach(([x, p], i) => a.slice(i + 1).forEach(([y, q]) => {
        if (x.contains(y) || y.contains(x)) return;
        if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 2 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 4) bad.add('互相重疊：' + label(x) + ' 和 ' + label(y));
      }));
    }
  };
  cross('#mode', 'span'); cross('.summary', '.number,.noSide,.noMeta,.timing,.amount,.toggle,.badge,.risk,.changes,.mobileDuration,.mobileQty');
  // 每班車的車次剛好出現一次；座位標籤要完整留在畫面內
  for (const t of document.querySelectorAll('.train')) if (seen(t) && [...t.querySelectorAll('.number,.noSide,.noMeta')].filter(seen).length !== 1) bad.add('車次沒有剛好出現一次');
  for (const e of document.querySelectorAll('.summary .badge')) if (seen(e) && e.getBoundingClientRect().right > e.closest('.summary').getBoundingClientRect().right + 1) bad.add('座位標籤超出畫面');
  // 手機：座位標籤不能黏在時間旁邊；票價要嘛每班都和時間同一行，要嘛每班都在下一行
  if (width < 960) {
    const spots = new Set();
    for (const t of document.querySelectorAll('.train')) if (seen(t)) {
      const [a, m, g] = ['.timing', '.amount', '.badges'].map(x => t.querySelector(x).getBoundingClientRect());
      if (g.top < a.bottom - 4) bad.add('座位標籤黏在時間旁邊');
      spots.add(m.top > a.bottom - 6 ? '下一行' : '同一行');
    }
    if (spots.size > 1) bad.add('票價的位置每班不一樣');
  }
  cross('.leg', '.places strong,.badge,.legMoney,.risk'); cross('.planHead', '.compact,strong'); cross('.cheaper', 'b,span'); cross('.helpLink', 'button,a');
  for (const e of document.querySelectorAll('.places strong,.badge,.amount')) if (seen(e) && e.offsetHeight > parseFloat(getComputedStyle(e).fontSize) * 2.7) bad.add('不該拆行：' + label(e));
  if (document.documentElement.scrollWidth > width + 1) bad.add('整頁可以左右滑動');
  // 查詢區：看得到的字要等於選單選到的，而且完整留在框內
  const at = e => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); }, mid = r => (r.left + r.right) / 2;
  const same = (what, x, y, most = 2) => { if (Math.abs(x - y) > most) bad.add(`沒有置中：${what}差 ${Math.round(x - y)}`); };
  for (const e of document.querySelectorAll('.show')) {
    const pick = e.previousElementSibling, box = e.getBoundingClientRect(), r = at(e.querySelector('b'));
    if (e.innerText.trim() !== pick.selectedOptions[0]?.text) bad.add('顯示的字和選單不同：' + pick.id);
    if (r.left < box.left + 1 || r.right > box.right - 8 || r.height > box.height) bad.add('選單切字：' + pick.id);
  }
  for (const f of document.querySelectorAll('.pair label,.dateF,.qtyF,.timeF')) {
    const cap = at(f.querySelector('.cap')), box = f.getBoundingClientRect(), what = f.querySelector('.cap').textContent;
    same(what + '標題', mid(cap), f.className === 'timeF' ? mid(at(f.querySelector('.dash'))) : mid(box)); // 時間範圍在「–」正上方
    if (cap.left < box.left + 2 || cap.right > box.right - 2) bad.add('標題比框寬：' + what);
    // 標題不能壓到框裡的字
    for (const e of f.querySelectorAll('.show b,#mode span')) { const r = at(e), s = parseFloat(getComputedStyle(e).fontSize); if ((r.top + r.bottom) / 2 - s / 2 < cap.bottom - 3) bad.add('標題和內容太擠：' + what); }
  }
  for (const f of document.querySelectorAll('.pair label,.qtyF')) same(f.querySelector('.cap').textContent + '內容', mid(at(f.querySelector('.show b'))), mid(f.getBoundingClientRect()), 3);
  const line = document.querySelector('#mode'), over = at(document.querySelector('.timeF .cap')), edge = line.getBoundingClientRect().right;
  if (parseFloat(getComputedStyle(line).borderRightWidth) && edge > over.left - 4 && edge < over.right + 4) bad.add('直線碰到標題：時間範圍');
  // 交換按鈕在正中間，不能碰到兩邊的站名和箭頭
  const swap = document.querySelector('#swapRoute').getBoundingClientRect(), [from, to] = [...document.querySelectorAll('.pair .show')].map(e => { const b = at(e.querySelector('b')), s = parseFloat(getComputedStyle(e).fontSize); return {left: b.left, right: b.right + s * .52}; });
  same('交換按鈕', mid(swap), mid(document.querySelector('.pair').getBoundingClientRect())); if (from.right > swap.left - 2 || to.left < swap.right + 2) bad.add('站名和交換按鈕太擠');
  const [lo, hi] = ['#lo', '#hi'].map(x => document.querySelector(x).parentElement), dash = lo.nextElementSibling;
  // 選到「次日」時兩邊的字不一樣長，改看「–」是否在兩個時間欄的正中間
  if (hi.innerText.includes('次日')) { if (Math.abs(lo.offsetTop - hi.offsetTop) > 2) bad.add('兩個時間不在同一行'); same('「–」', mid(at(dash)), (lo.getBoundingClientRect().left + hi.getBoundingClientRect().right) / 2); }
  else if (Math.abs(lo.offsetTop - hi.offsetTop) < 3) same('「–」', mid(at(dash)), (at(lo.querySelector('b')).right + parseFloat(getComputedStyle(lo.querySelector('.show')).fontSize) * .94 + at(hi.querySelector('b')).left) / 2, 5); // 左邊算到箭頭為止
  if (Math.abs(lo.offsetTop - hi.offsetTop) < 3) { const g = at(dash), t = at(lo.querySelector('b')); if (Math.abs(g.top + g.bottom - t.top - t.bottom) > 3) bad.add('「–」和時間高低不齊'); }
  // 班次表：標題中間要對齊下面內容的中間；隱形的字不算
  const text = e => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, n => n.data.trim() && !n.parentElement.closest('.dayMarker') ? 1 : 3), a = []; while (w.nextNode()) { const g = document.createRange(); g.selectNodeContents(w.currentNode); a.push(g.getBoundingClientRect()); } return {left: Math.min(...a.map(r => r.left)), right: Math.max(...a.map(r => r.right))}; };
  for (const table of document.querySelectorAll('.table')) {
    const head = table.querySelector('.thead'); if (!head || !seen(head)) continue;
    const [, combo, changes, amount, no] = head.children, [dep, arr] = head.querySelectorAll('.timing>span'), ends = [];
    for (const t of table.querySelectorAll('.train')) {
      const b = t.querySelectorAll('.timing b'), c = text(t.querySelector('.changes')), m = text(t.querySelector('.amount')), parts = [...t.querySelectorAll('.combo .badge,.combo .risk,.combo .onlyFree,.combo .ok')].filter(seen).map(e => e.getBoundingClientRect());
      const k = {left: Math.min(...parts.map(r => r.left)), right: Math.max(...parts.map(r => r.right))};
      same('車次', mid(text(no)), mid(text(t.querySelector('.number')))); same('出發', mid(text(dep)), mid(text(b[0]))); same('抵達', mid(text(arr)), mid(text(b[1])));
      same('座位搭配', mid(text(combo)), mid(k)); same('換座', mid(text(changes)), mid(c)); same('合計', mid(text(amount)), mid(m));
      ends.push(m.right);
      if (m.left - c.right < 6) bad.add('換座和金額太擠'); if (c.left - k.right < 6) bad.add('座位搭配和換座太擠'); if (k.left - text(b[1]).right < 6) bad.add('抵達時間和座位搭配太擠');
    }
    if (Math.max(...ends) - Math.min(...ends) > 3) bad.add('金額的個位數沒有對齊');
  }
  return [...bad];
}

// ---- 逐一檢查 ----
const problems = []; let count = 0;
await mkdir('check-shots', {recursive: true});
for (const engine of ENGINES) {
  const browser = await playwright[engine].launch();
  for (const [width, zoom] of [...PHONES.flatMap(w => PHONE_ZOOM.map(z => [w, z])), ...WIDE]) {
    const phone = width < 700, name = `${NAMES[engine]}　寬 ${width}　字 ${zoom} 倍`, found = [];
    const ctx = await browser.newContext({viewport: {width, height: 844}, isMobile: phone, hasTouch: phone, timezoneId: 'Asia/Taipei', locale: 'zh-TW'});
    const page = await ctx.newPage(); page.setDefaultTimeout(10000);
    // 記下按「分享給朋友」時送出的內容，不真的打開分享選單
    await page.addInitScript(() => { const keep = async d => { window.sent = typeof d === 'string' ? d : d.text + d.url; };
      Object.defineProperty(navigator, 'share', {value: keep, configurable: true}); Object.defineProperty(navigator, 'clipboard', {value: {writeText: keep}, configurable: true}); });
    // iPhone 和 Mac 的 Safari 點按鈕時，按鈕不會取得焦點，焦點會跑到外層。GitHub 上的 Safari 核心沒有這個行為，所以在這裡模擬
    await page.addInitScript(() => document.addEventListener('mousedown', e => {
      const b = e.target.closest?.('button'); if (!b || !window.likeSafari) return;
      e.preventDefault(); const up = b.parentElement?.closest('[tabindex],a[href]'); if (up) up.focus({preventScroll: true}); else document.activeElement?.blur?.();
    }));
    const hit = l => phone ? l.tap() : l.click();
    page.on('pageerror', e => found.push('程式錯誤：' + e.message));
    // 計次服務不屬於版面檢查，不連出去
    await page.route(u => u.origin !== url, r => r.abort());
    const look = async where => { if (zoom !== 1) await page.evaluate(enlarge, zoom); found.push(...(await page.evaluate(inspect, width)).map(x => where + '　' + x)); };
    const expect = (ok, text) => { if (!ok) found.push('功能：' + text); };
    try {
      await page.goto(url);
      expect(await page.isVisible('#gate'), '進站沒有出現聲明');
      expect(!/__[A-Z_]+__/.test(await page.content()), '網頁有沒填好的內容');
      expect(!(await page.isVisible('#howTo')), '每天第一次的聲明不該出現使用說明');
      await look('聲明');
      // 字放很大時，聲明和按鈕仍要完整留在畫面寬度內，捲得到也按得到
      expect(await page.evaluate(w => { const b = document.querySelector('#agree'); b.scrollIntoView({block: 'nearest'}); const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= w + 1 && r.top >= 0 && r.bottom <= innerHeight + 1 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b; }, width), '按不到「我已閱讀並了解」');
      await page.click('#agree');
      expect(!(await page.isVisible('#gate')), '確認後聲明沒有關閉');
      await look('首頁');
      // 晚上的情境：20:30 起，結束時間選得到較寬的「次日」。不管幾點執行都要檢查到
      const night = await page.evaluate(() => {
        const put = (id, v) => { const s = document.querySelector(id); s.value = v; s.dispatchEvent(new Event('change', {bubbles: true})); };
        const hi = document.querySelector('#hi'), day = document.querySelector('#day'), before = [day.value, document.querySelector('#lo').value, hi.value];
        put('#day', day.options[1].value); put('#lo', '20:30'); const late = [...hi.options].find(o => o.text.startsWith('次日')); if (late) put('#hi', late.value);
        return late ? before : null;
      });
      expect(night, '20:30 起的查詢選不到次日'); await look('晚上的查詢');
      if (night && !phone && await page.evaluate(() => getComputedStyle(document.querySelector('#lo')).appearance === 'base-select')) for (const last of [true, false]) {
        await page.evaluate(last => { const s = document.querySelector('#hi'); s.value = [...s.options].find(o => o.text.startsWith('次日') === last).value; s.dispatchEvent(new Event('change', {bubbles: true})); }, last);
        await page.click('#hi'); await page.waitForTimeout(100);
        expect(await page.evaluate(() => { const s = document.querySelector('#hi'), b = s.getBoundingClientRect(); return [...s.options].every(o => { const g = document.createRange(); g.selectNodeContents(o); const t = g.getBoundingClientRect(); return Math.abs(t.left + t.right - b.left - b.right) < 4; }); }), '晚上拉開結束時間，選項沒有置中');
        await page.keyboard.press('Escape'); await page.waitForTimeout(60);
      }
      if (night) await page.evaluate(v => ['#day', '#lo', '#hi'].forEach((id, i) => { const s = document.querySelector(id); s.value = v[i]; s.dispatchEvent(new Event('change', {bubbles: true})); }), night);
      // 出發／抵達直接點選：點了要換過去，兩個都要好按（手機至少 44 高）
      for (const m of ['arr', 'dep']) { await hit(page.locator(`#mode label:has(#${m})`)); expect(await page.isChecked('#' + m), '出發／抵達點了沒有換'); }
      if (phone) expect(await page.evaluate(() => [...document.querySelectorAll('#mode label')].every(l => { const r = l.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [-21, 21].every(d => l.contains(document.elementFromPoint(x, y + d))); })), '出發／抵達按鈕太矮，不好按');
      if (phone && zoom === 1 && width >= 360) expect(!(await page.$('.fields.stack')), '一般字級時，日期和人數被拆成兩列');
      // 用滑鼠的電腦：選單拉開後選項置中、目前選的看得到、不超出畫面，按 Esc 會關。不支援的瀏覽器用系統選單，略過
      if (!phone && await page.evaluate(() => getComputedStyle(document.querySelector('#lo')).appearance === 'base-select')) for (const id of ['from', 'to', 'day', 'lo', 'hi', 'qty']) {
        await page.click('#' + id); await page.waitForTimeout(100);
        const wrong = await page.evaluate(id => {
          const s = document.querySelector('#' + id), now = s.selectedOptions[0], c = now.getBoundingClientRect(), b = s.getBoundingClientRect(), bad = [];
          if (![...s.options].every(o => { const g = document.createRange(); g.selectNodeContents(o); const t = g.getBoundingClientRect(); return Math.abs(t.left + t.right - b.left - b.right) < 4; })) bad.push('選項沒有置中');
          if (c.top < 0 || c.bottom > innerHeight || document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2) !== now) bad.push('看不到目前選的項目');
          return bad;
        }, id);
        await page.keyboard.press('Escape'); await page.waitForTimeout(60);
        if (await page.evaluate(id => document.querySelector('#' + id + ' option').getBoundingClientRect().height > 0, id)) wrong.push('按 Esc 沒有關');
        for (const x of wrong) expect(false, '拉開的選單 ' + id + '：' + x);
      }
      const day = await page.$$eval('#day option', o => o[2].value);
      await page.selectOption('#day', day); await page.selectOption('#lo', '10:00'); await page.selectOption('#hi', '13:00'); await page.selectOption('#qty', '10');
      for (const [from, to] of [['0', 'B'], ['B', '1']]) {
        await page.selectOption('#from', from); await page.selectOption('#to', to);
        await page.click('#queryButton'); await page.waitForSelector('.train');
        await page.waitForTimeout(900);
        expect(await page.evaluate(() => { const y = document.querySelector('#results').getBoundingClientRect().top; return y >= 0 && y < innerHeight * .75; }), '查完後沒有捲到結果');
        const n = await page.locator('.train').count(); expect(n >= 5, '查到的班次太少');
        await look('班次列表');
        // 一般字級、390 以上的手機，5 位數以內的票價要和時間同一行
        if (phone && zoom <= 1.25 && width >= 390) expect(await page.evaluate(() => [...document.querySelectorAll('.train')].every(t => { const a = t.querySelector('.timing').getBoundingClientRect(), b = t.querySelector('.amount').getBoundingClientRect(); return Math.abs((a.top + a.bottom) - (b.top + b.bottom)) < 16; })), '票價被擠到下一行');
        // 每一種座位搭配都展開看
        for (let i = 0; i < Math.min(n, 8); i++) await page.locator('.train').nth(i).locator('.summary').click();
        if (from === 'B' && !(await page.isVisible('#d0142'))) await page.click('#t0142 .summary');
        await look('展開明細');
      }
      // 只剩自由座的班次和其他班次同一張表，照時間排
      expect(await page.evaluate(() => { const t = [...document.querySelectorAll('#results > .table .timing b:first-of-type')].map(e => (e.querySelector('.dayMarker') ? '1' : '0') + e.textContent.slice(-5)); return t.length > 0 && t.every((x, i) => !i || t[i - 1] <= x); }), '班次沒有照時間排');
      // 缺座位資料的班次要標出來，不能看起來像賣完
      const lost = page.locator('section.fallback', {hasText: '暫無座位資料'});
      expect(await lost.locator('.train').count() === 1 && await lost.locator('#t0142').count() === 1, '缺座位資料的班次沒有標出來');
      expect((await page.innerText('#results')).includes('暫無座位資料的車次　0144'), '缺資料又沒有自由座的班次沒有標出來');
      expect((await page.innerText('#d0142')).includes('不代表賣完'), '缺座位資料的明細沒有說明');
      // 首選是全程商務、另有便宜又不用站的搭法：要提示，按下就切換
      const hint = page.locator('#t0138 .cheaper');
      expect(await hint.count() === 1 && (await hint.innerText()).includes('每人省約'), '沒有提示較便宜的搭法');
      const before = await page.innerText('#t0138 .amount'); await hint.click();
      expect(await hint.count() === 0 && await page.innerText('#t0138 .amount') !== before && !(await page.innerText('#t0138 .combo')).includes('可能站'), '按提示後沒有切換到較便宜的搭法');
      const menu = page.locator('[data-act=menu]').first();
      if (await menu.count()) {
        // 兩種點法都要能切換：按鈕會取得焦點（Android、電腦 Chrome）和不會（iPhone、Safari）
        const label = page.locator('.train', {has: page.locator('[data-act=menu]')}).first().locator('.compact');
        for (const safari of [false, true]) {
          const who = safari ? '（iPhone 點法）' : '';
          await page.evaluate(v => { window.likeSafari = v; }, safari);
          await hit(menu); expect(await page.locator('.pickList').count() === 1, '建議選單打不開' + who); if (!safari) await look('建議選單');
          const all = page.locator('.pickList button'), n = await all.count(), want = '建議 ' + (safari ? 1 : n);
          await hit(all.nth(safari ? 0 : n - 1)); await page.waitForTimeout(50);
          expect(await page.locator('.pickList').count() === 0, '選完後選單沒有收起' + who); expect(await label.innerText() === want, '點其他建議沒有切換' + who); await look('換建議後');
        }
      } else expect(false, '找不到可切換的建議');
      const row = page.locator('.train.open').first(), legs = p => p.locator('.train.open .legs').first().innerText();
      await row.locator('[data-act=share]').click(); await page.waitForFunction(() => window.sent, null, {timeout: 3000});
      const sent = await page.evaluate(() => window.sent), hash = sent.slice(sent.indexOf('#')), no = (await row.getAttribute('id')).slice(1); await look('按下分享後');
      expect(hash.startsWith(`#B1-${day}-dep-1000-1300-10-${no}-`) && sent.includes(no + ' 次，左營'), '分享內容不對：' + sent);
      const friend = await ctx.newPage(); friend.setDefaultTimeout(10000); friend.on('pageerror', e => found.push('分享連結程式錯誤：' + e.message));
      await friend.route(u => u.origin !== url, r => r.abort()); await friend.goto(url + '/' + hash); await friend.waitForSelector('#t' + no + '.open');
      expect(await legs(friend) === await legs(page), '朋友打開分享連結，看到的座位搭配不同'); await friend.close();
      await page.click('#showTerms'); expect(await page.isVisible('#howTo') && (await page.innerText('#howTo')).startsWith('拼座是什麼？'), '使用說明打不開'); await look('使用說明');
      await page.click('#agree'); expect(!(await page.isVisible('#gate')), '使用說明關不掉');
      // 票況時間只在頁首寫一次。平常結果上方沒有提醒，資料太舊或營運異常時才出現，而且要捲到看得到的地方
      const times = () => page.evaluate(() => (document.body.innerText.match(/上次更新於|前的票況|剛更新的票況|票況時間/g) || []).join());
      expect(await times() === '上次更新於' && !(await page.isVisible('#sourceNote')), '票況時間不只一處：' + await times());
      if (zoom === 1) {
        for (const [change, want] of [[d => ({...d, srcMs: Date.now() - 20 * 3600000}), '票況可能差很多'], [d => ({...d, alert: 'warn'}), '高鐵營運異常，請先看高鐵公告']]) {
          const fake = async r => { const got = await r.fetch(); await r.fulfill({response: got, json: change(await got.json())}); };
          const data = u => u.origin === url && u.pathname.includes('/data/'); await page.route(data, fake);
          const today = await page.evaluate(() => document.querySelector('#day').options[0].value), old = await page.inputValue('#day');
          if (want.startsWith('高鐵')) await page.evaluate(d => { const s = document.querySelector('#day'); s.value = d; s.dispatchEvent(new Event('change', {bubbles: true})); }, today);
          await page.evaluate(() => scrollTo(0, 0)); await page.click('#queryButton'); await page.waitForSelector('#sourceNote:not([hidden])', {timeout: 6000}).catch(() => {});
          await page.waitForTimeout(700); const said = await page.isVisible('#sourceNote') ? await page.innerText('#sourceNote') : '（沒有出現）';
          expect(said === want, '提醒不對：要「' + want + '」，實際「' + said + '」');
          expect(await page.evaluate(() => { const r = document.querySelector('#sourceNote').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), '提醒沒有捲到看得到的地方');
          expect(await times() === '上次更新於', '有提醒時，票況時間不只一處'); await look('有提醒時');
          await page.unroute(data, fake); await page.evaluate(d => { const s = document.querySelector('#day'); s.value = d; s.dispatchEvent(new Event('change', {bubbles: true})); }, old);
        }
      }
      // 骨架畫面：等得久才浮現，外框裡不能有像車次或票價的字，位置要和結果一樣，換上結果後要消失；很快查到就不能閃一下
      if (zoom === 1) {
        let delay = 2200;
        const slow = async r => { await new Promise(ok => setTimeout(ok, delay)); await r.continue().catch(() => {}); };
        await page.route(u => u.origin === url && u.pathname.includes('/data/'), slow);
        const top = sel => page.evaluate(x => Math.round(document.querySelector(x).getBoundingClientRect().top + scrollY), sel);
        await page.click('#queryButton'); await page.waitForSelector('#ghost', {state: 'visible', timeout: 1200});
        expect(!(await page.isVisible('#results')) && !/\d/.test(await page.evaluate(() => [...document.querySelectorAll('.ghostRow')].map(e => e.textContent).join(''))), '等待時的外框裡有數字，或舊結果還在');
        await page.waitForTimeout(700);
        // 開著「減少動態效果」：保留淡入，不能有重複閃動
        const moves = () => page.evaluate(() => ['.ghostRow', '#ghost i'].map(x => getComputedStyle(document.querySelector(x)).animationName).join());
        const full = await moves(); await page.emulateMedia({reducedMotion: 'reduce'}); const calm = await moves(); await page.emulateMedia({reducedMotion: 'no-preference'});
        expect(full === 'appear,breathe' && calm === 'appear,none', '等待外框的動態不對：' + full + ' / ' + calm);
        const seen = await page.evaluate(() => [...document.querySelectorAll('.ghostRow')].map(e => +getComputedStyle(e).opacity));
        expect(seen[0] > seen[1] && seen[1] > seen[3] && seen[4] < .1, '外框沒有一列接一列浮現：' + seen);
        await page.waitForTimeout(600); const first = await top('.ghostRow'); await look('等待中的外框');
        await page.waitForSelector('.train'); expect(await page.isEnabled('.train .summary') && !(await page.isVisible('#ghost')), '結果出來後外框沒有消失');
        await page.waitForTimeout(100);
        expect(Math.abs(await top('#results .train') - first) <= 2, '等待的外框和結果位置不同，畫面會跳動');
        delay = 0; await page.evaluate(() => { window.flashed = false; new MutationObserver(() => { if (!document.querySelector('#ghost').hidden) window.flashed = true; }).observe(document.querySelector('#ghost'), {attributes: true}); });
        const took = Date.now(); await page.click('#queryButton'); await page.waitForSelector('.train'); const ms = Date.now() - took;
        await page.waitForTimeout(400); expect(ms > 250 || !(await page.evaluate(() => window.flashed)), '很快就查到，外框卻閃了一下');
      }
    } catch (e) { found.push('操作中斷：' + e.message.split('\n')[0]); }
    count++;
    const list = [...new Set(found)];
    if (list.length) {
      problems.push(...list.map(x => name + '　' + x));
      await page.screenshot({path: `check-shots/${engine}-${width}-${zoom}.png`, fullPage: true}).catch(() => {});
    }
    await ctx.close();
  }
  await browser.close();
}
web.close();
if (problems.length) {
  console.log(`檢查沒通過，共 ${problems.length} 個問題：\n` + problems.join('\n'));
  if (process.env.GITHUB_ACTIONS) console.log('::error::版面或功能檢查沒通過，網站維持上一版，請看上方清單');
  process.exit(1);
}
console.log(`檢查通過：${count} 種組合都沒有問題`);
