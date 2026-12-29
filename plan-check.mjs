// 上線前的自動檢查：排座位算得對不對。不需要網路，幾秒內跑完。
// 1. 手寫的固定考題，答案是人工算好的
// 2. 大量虛構班次，用另一種寫法重算一遍，核對建議是否一致
// 用法：node plan-check.mjs。沒通過就結束並回報錯誤，網站不更新
import {readFileSync} from 'node:fs';

const js = readFileSync(new URL('template.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)?.[1] || '';
function part(from, to) {
  const a = js.indexOf(from), b = js.indexOf(to, a);
  if (a < 0 || b < 0) throw Error('template.html 找不到「' + from + '」到「' + to + '」這一段，請一起更新 plan-check.mjs');
  return js.slice(a, b);
}
const app = new Function(part('// domain/stations', 'const $=id=>') + 'const latest=new Map();let q;' +
  part('function withLatest(', 'async function loadDate(') + part('function cheaperHint(', 'function changeText(') +
  'return {findPlans,normalize,snapshot,price,unreserved,withLatest,latest,hint:(t,p,x)=>{q=x;return cheaperHint(t,p)}}')();

const wrong = new Map();
let asked = 0;
function expect(ok, rule, example) { asked++; if (!ok) { if (!wrong.has(rule)) wrong.set(rule, []); wrong.get(rule).push(example); } }
const less = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

const DAY = '2030-01-15', ABC = '0123456789AB';
// 相鄰兩站的座位狀態，換算成任兩站：途中有一段沒票就是沒票，其次是缺資料、快賣完
const worst = list => 'X?LO'.split('').find(s => list.includes(s));
function makeDay(trains) {
  let count = 0;
  const rows = trains.map(({n, p, t, std, biz, free}) => {
    const od = {};
    for (let i = 0; i < p.length - 1; i++) for (let j = i + 1; j < p.length; j++) { od[p[i] + p[j]] = worst([...std.slice(i, j)]) + worst([...biz.slice(i, j)]); count++; }
    return {n, p, t, od, ...(free === false ? {free} : {})};
  });
  return {date: DAY, srcMs: 1.9e12, count, trains: rows};
}
const query = (from, to, more) => ({from, to, day: DAY, lo: 0, hi: 1439, when: 'dep', qty: 1, minNow: 0, ...more});
const ask = (trains, q) => app.findPlans(app.normalize(app.snapshot(makeDay(trains), DAY)), q);
const name = p => p.legs.map(l => l.from + l.to + '標商自'[l.c]).join(' ') + ' ' + p.total + '元 站' + p.mins;
const answer = r => ['report', 'unsure', 'pure', 'none'].map(k => r[k].map(t => t.no + (t.options.length ? '：' + t.options.map(name).join('；') : '')).join(' / ')).join(' | ');

// ---- 1. 固定考題：南港 0、台北 1、台中 6、左營 B，10:00 開、12:00 到 ----
const train = (std, biz, more) => ({n: '0101', p: '016B', t: [[600, 600], [610, 612], [660, 662], [720, 720]], std, biz, ...more});
const cases = [
  ['標準座全程有票，只列標準座和自由座', [train('OOO', 'OOO')], {}, '0101：0B標 1530元 站0；0B自 1480元 站120 |  |  | '],
  ['快賣完仍然買得到', [train('LLL', 'XXX')], {}, '0101：0B標 1530元 站0；0B自 1480元 站120 |  |  | '],
  ['都不用站時少換座優先，便宜的排後面', [train('OOX', 'OOO')], {}, '0101：0B商 2500元 站0；06標 6B商 2140元 站0；06標 6B自 1515元 站58；0B自 1480元 站120 |  |  | '],
  ['沒有全程對號座時，選站最少的搭法', [train('XXO', 'XXX')], {}, '0101：06自 6B標 1515元 站60；0B自 1480元 站120 |  |  | '],
  ['中途才換自由座的搭法不能當建議 1', [train('OXO', 'XXX')], {}, null],
  ['人數要乘進總價', [train('OOO', 'XXX')], {qty: 3}, '0101：0B標 4590元 站0；0B自 4440元 站120 |  |  | '],
  ['對號座全部賣完，只剩自由座', [train('XXX', 'XXX')], {}, ' |  | 0101：0B自 1480元 站120 | '],
  ['賣完又沒有自由座', [train('XXX', 'XXX', {free: false})], {}, ' |  |  | 0101'],
  ['缺座位資料要另外列，不能當成賣完', [train('???', '???')], {}, ' | 0101：0B自 1480元 站120 |  | '],
  ['沒有自由座的班次不能建議自由座', [train('XXO', 'XXX', {free: false})], {}, ' |  |  | 0101'],
  ['超出時段的班次不列', [train('OOO', 'OOO')], {lo: 601}, ' |  |  | '],
  ['依抵達時間查詢', [train('OOO', 'XXX')], {when: 'arr', lo: 720, hi: 720}, '0101：0B標 1530元 站0；0B自 1480元 站120 |  |  | '],
  ['已經開走的班次不列', [train('OOO', 'OOO')], {minNow: 601}, ' |  |  | '],
  ['反方向的班次不列', [train('OOO', 'OOO')], {from: 'B', to: '0'}, ' |  |  | ']
];
for (const [title, trains, more, right] of cases) {
  const r = ask(trains, query('0', 'B', more)), got = answer(r);
  if (right !== null) expect(got === right, '固定考題：' + title, '應該是「' + right + '」，算出「' + got + '」');
  else { const o = r.report[0]?.options || [];
    // 01標 16自 6B標 站 48 分，但那張自由座要到窗口買，只能列在後面並標示
    expect(o[0]?.mins === 60 && !o[0].remote && o.slice(1).some(p => p.remote && p.mins === 48), '固定考題：' + title, got); }
}
{ // 較便宜搭法的提示
  const hint = (std, biz, i, qty) => { const q = query('0', 'B', {qty}), t = ask([train(std, biz)], q).report[0]; return app.hint(t, t.options[i], q); };
  expect(/data-i="1"/.test(hint('OOX', 'OOO', 0, 2)) && hint('OOX', 'OOO', 0, 2).includes('NT$ 360<'), '固定考題：較便宜的提示', hint('OOX', 'OOO', 0, 2));
  expect(!hint('OOX', 'OOO', 1, 2) && !hint('OOO', 'OOO', 0, 1) && !hint('XXO', 'XXX', 0, 1), '固定考題：不該提示時不提示', '出現了多餘的提示');
}
{ // 換上即時票況
  const data = app.snapshot(makeDay([train('OOO', 'OOO'), train('OOO', 'OOO', {n: '0102'}), train('OOO', 'OOO', {n: '0103'})]), DAY);
  app.latest.set(DAY, {srcMs: data.srcMs + 1, rows: new Map([['0101', ['016B', 'OLX', 'LOO']], ['0102', ['016B', 'OOO', 'OOO']]])});
  const got = app.withLatest(data).trains.map(t => t.od['0B'] + t.od['06']).join();
  expect(got === 'XLLL,OOOO,????', '固定考題：換上即時票況', got);
}

// ---- 2. 虛構班次：直接從票況重算，不使用網站的排座位程式 ----
let seed = 20300115;
const rnd = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 4294967296 * n); };
const pick = s => s[rnd(s.length)];
function randomTrain(k) {
  let p = [...ABC].filter(() => rnd(4)); if (p.length < 3) p = ['0', '6', 'B'];
  if (rnd(2)) p.reverse();
  let at = 330 + rnd(1050);
  const t = p.map((_, i) => { const a = at, d = i && i < p.length - 1 ? a + rnd(4) : a; at = d + 7 + rnd(25); return [a, d]; });
  const kind = pick(['OL', 'OOLX', 'OLXX', 'OXXX', 'LX', 'X', 'OLX?', '?']);
  const line = () => p.slice(1).map(() => pick(kind)).join('');
  return {n: String(k + 101).padStart(4, '0'), p: p.join(''), t, std: line(), biz: line(), ...(rnd(6) ? {} : {free: false})};
}
// 所有買得到的搭法：先決定在哪裡換座，再決定每段坐什麼
function everyPlan(t, from, to, qty) {
  const a = t.p.indexOf(from), z = t.p.indexOf(to), out = [], cuts = [[]];
  for (let i = a + 1; i < z; i++) { cuts.push([i]); for (let j = i + 1; j < z; j++) cuts.push([i, j]); }
  for (const cut of cuts) {
    const at = [a, ...cut, z];
    for (let c = 0; c < 3 ** (at.length - 1); c++) {
      const seat = at.slice(1).map((_, k) => Math.floor(c / 3 ** k) % 3);
      if (seat.some((s, k) => k && s === seat[k - 1])) continue;
      let ok = true, mins = 0, each = 0;
      seat.forEach((s, k) => {
        const i = at[k], j = at[k + 1], x = ABC.indexOf(t.p[i]), y = ABC.indexOf(t.p[j]);
        if (s === 2) { if (t.free === false) ok = false; mins += t.t[j][0] - t.t[i][1]; each += app.unreserved[Math.max(x, y)][Math.min(x, y)]; }
        else { if (/[X?]/.test((s ? t.biz : t.std).slice(i, j))) ok = false; const fare = app.price(t.p[i], t.p[j], s); if (!fare) ok = false; each += fare; }   // 南港、台北、板橋之間沒賣商務座
      });
      if (ok) out.push({id: seat.map((s, k) => t.p[at[k]] + t.p[at[k + 1]] + '標商自'[s]).join(' ') + ' ' + each * qty + '元 站' + mins,
        mins, legs: seat.length, total: each * qty, window: seat.some((s, k) => k && s === 2)});
    }
  }
  return out;
}
let compared = 0;
for (let round = 0; round < 200; round++) {
  const trains = Array.from({length: 40}, (_, k) => randomTrain(k)), all = app.normalize(app.snapshot(makeDay(trains), DAY));
  for (let k = 0; k < 6; k++) {
    const from = pick(ABC), to = pick(ABC.replace(from, '')), lo = rnd(1200), late = lo >= 1200 || !rnd(4);
    const q = query(from, to, {qty: 1 + rnd(10), when: pick(['dep', 'arr']), lo: late ? 1200 + rnd(240) : lo, minNow: rnd(3) ? 0 : rnd(1440)});
    q.hi = late && rnd(2) ? rnd(181) : q.lo + rnd(1440 - q.lo);
    const r = app.findPlans(all, q), listed = ['report', 'unsure', 'pure', 'none'].flatMap(g => r[g].map(t => ({g, t})));
    const end = q.hi < q.lo ? q.hi + 1440 : q.hi;
    const should = trains.filter(t => { const i = t.p.indexOf(from), j = t.p.indexOf(to); if (i < 0 || j <= i || t.t[i][1] < q.minNow) return false;
      const m = q.when === 'arr' ? t.t[j][0] : t.t[i][1]; return m >= q.lo && m <= end; });
    expect(listed.map(x => x.t.no).sort().join() === should.map(t => t.n).sort().join(), '該列的班次沒有漏、也沒有多', JSON.stringify(q));
    for (const g of ['report', 'unsure', 'pure']) expect(r[g].every((t, i) => !i || !less([t.time, t.no], [r[g][i - 1].time, r[g][i - 1].no])), '班次照時間排', JSON.stringify(q));
    for (const {g, t: row} of listed) {
      const t = trains.find(x => x.n === row.no), plans = everyPlan(t, from, to, q.qty), o = row.options, where = `${t.p} ${t.std}/${t.biz} ${from}→${to} ${q.qty}人：${o.map(name).join('；')}`;
      compared++;
      const sure = plans.filter(p => !p.window).sort((a, b) => less([a.mins, a.legs, a.total], [b.mins, b.legs, b.total]) ? -1 : 1), best = sure[0];
      expect(!!o.length === !!best, '有買得到的搭法就要列出，沒有就不能列', where);
      // 途中任何一段買得到票的區間缺資料，就算缺資料（跨過賣完那一段的區間是賣完，不是缺資料）
      let lost = false;
      for (let i = t.p.indexOf(from); i < t.p.indexOf(to); i++) for (let j = i + 1; j <= t.p.indexOf(to); j++)
        if (worst([...t.std.slice(i, j)]) === '?' || app.price(t.p[i], t.p[j], 1) && worst([...t.biz.slice(i, j)]) === '?') lost = true;
      expect(!!row.unknown === lost, '缺座位資料要標出來', where);
      const free = best && o[0]?.legs.every(l => l.c === 2);
      expect(g === (!best ? 'none' : !free ? 'report' : lost ? 'unsure' : 'pure'), '班次放在正確的區塊', g + ' ' + where);
      if (!best || !o.length) continue;
      expect(o[0].mins === best.mins && o[0].legs.length === best.legs && o[0].total === best.total && !o[0].remote, '建議 1：站最少、換座最少、最便宜', where + '　應該是 ' + best.id);
      expect(o.length <= 4, '每班車最多 4 個建議', where);
      expect(new Set(o.map(name)).size === o.length, '建議不能重複', where);
      for (const p of o) { const real = plans.find(x => x.id === name(p)); expect(!!real, '建議的每一段都買得到，時間和票價正確', name(p) + '　' + where);
        expect(!real || !!p.remote === real.window, '要到窗口買的自由座票有標示', name(p)); }
      const others = o.slice(1);
      expect(others.every(p => p.mins < best.mins ? p.remote : p.total < best.total), '其他建議要站更少或更便宜', where);
      // 每人省 50 元以上、不用站的搭法不能漏掉（首選也不用站時）
      const cheap = Math.min(...plans.filter(p => !p.mins).map(p => p.total));
      if (!best.mins && best.total - cheap >= 50 * q.qty) expect(others.some(p => !p.mins && p.total < best.total), '不用站又較便宜的搭法要列出', where);
      const whole = plans.find(p => p.legs === 1 && p.mins && !p.window);
      // 例外：有別的搭法站得更少又不比它貴
      if (whole && whole.total < best.total && !plans.some(p => p.mins < whole.mins && p.total <= whole.total)) expect(others.some(p => p.total === whole.total && p.mins === whole.mins), '全程自由座要列出', where);
    }
  }
}
expect(compared > 2000, '虛構班次的數量足夠', compared);

if (wrong.size) {
  console.log('排座位檢查沒通過：');
  for (const [rule, list] of wrong) console.log(`・${rule}（${list.length} 次），例如：${list[0]}`);
  if (process.env.GITHUB_ACTIONS) console.log('::error::排座位檢查沒通過，網站維持上一版，請看上方清單');
  process.exit(1);
}
console.log(`排座位檢查通過：${cases.length + 3} 題固定考題，${compared} 筆虛構班次，共核對 ${asked} 次`);
