// 暫時的查詢：TDX 最遠能查到哪一天的時刻表、座位和自由座。只讀取，不更新網站。
const B='https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/',sleep=ms=>new Promise(r=>setTimeout(r,ms));
const plus=n=>new Date(Date.now()+288e5+n*864e5).toISOString().slice(0,10);
const a=await fetch('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token',{method:'POST',body:new URLSearchParams({grant_type:'client_credentials',client_id:process.env.TDX_CLIENT_ID.trim(),client_secret:process.env.TDX_CLIENT_SECRET.trim()})});
if(!a.ok)throw Error('登入失敗 '+a.status);
const h={authorization:'Bearer '+(await a.json()).access_token};
async function q(name,path,sum){
 const r=await fetch(B+path+(path.includes('?')?'&':'?')+'%24format=JSON',{headers:h,signal:AbortSignal.timeout(60000)}),t=await r.text();
 let s='';try{s=sum(JSON.parse(t))}catch(e){s=t.slice(0,120)}
 console.log('結果',name,r.status,Buffer.byteLength(t)+'B','傳輸',r.headers.get('content-length'),r.headers.get('content-encoding'),'改',r.headers.get('last-modified'),'|',s);
 await sleep(13000);
}
await q('可查日期','DailyTimetable/TrainDates',d=>[d.StartDate,d.EndDate,d.TrainDates.length,d.UpdateTime].join(' '));
const seat=d=>{const L=d.AvailableSeats||[],c={};for(const t of L)for(const s of t.StopStations)c[s.StandardSeatStatus]=(c[s.StandardSeatStatus]||0)+1;return `${d.TrainDate} ${L.length} 班 來源 ${d.SrcUpdateTime} ${JSON.stringify(c)}`};
for(const n of [14,27,28,29])await q('座位+'+n,'AvailableSeatStatus/Train/Leg/TrainDate/'+plus(n)+'?%24select=TrainNo,StopStations',seat);
for(const n of [7,14,21,28])await q('時刻+'+n,'DailyTimetable/TrainDate/'+plus(n),d=>plus(n)+' '+d.length+' 班');
for(const n of [14,28])await q('自由座+'+n,'DailyFreeSeatingCar/TrainDate/'+plus(n),d=>plus(n)+' '+(d.FreeSeatingCars||[]).length+' 班');
