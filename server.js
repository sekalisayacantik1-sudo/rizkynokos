const express=require('express'); const path=require('path');
const app=express(); const WEB='https://zevaldigital.com';
const NOMERIN_URL='https://api.nomerin.id'; const NOMERIN_KEY=process.env.NOKOS_API_KEY;
const ambil=(...n)=>{for(const x of n)if(process.env[x])return process.env[x];return''};
const ZEVAL_EMAIL=ambil('ZEVAL_EMAIL','ZEVAL_ID','EMAIL','USERNAME');
const ZEVAL_PASS=ambil('ZEVAL_PASSWORD','ZEVAL_PASS','PASSWORD');
app.use(express.json()); app.use(express.static(path.join(__dirname,'public')));
const orders=new Map(); let offerCache=null,offerCacheTime=0,browser=null;
async function getBrowser(){
  if(browser&&browser.isConnected())return browser;
  const puppeteer=require('puppeteer-core');
  browser=await puppeteer.launch({args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--single-process'],executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true});
  console.log('BROWSER JALAN'); return browser;
}
async function tungguEmail(p){for(let i=0;i<25;i++){const a=await p.evaluate(()=>!!document.querySelector('input[name="email"],input[type="email"],input[placeholder*="mail" i]')).catch(()=>false);if(a)return true;await new Promise(r=>setTimeout(r,1500));}return false;}
async function loginDiPage(p){
  await p.goto(WEB+'/auth/login',{waitUntil:'domcontentloaded',timeout:60000}); await tungguEmail(p);
  const e='input[name="email"],input[type="email"],input[placeholder*="mail" i]';
  await p.waitForSelector(e,{timeout:30000}); await p.click(e); await p.type(e,ZEVAL_EMAIL||'',{delay:40});
  const s='input[name="password"],input[type="password"]'; await p.click(s); await p.type(s,ZEVAL_PASS||'',{delay:40});
  await p.evaluate(()=>{const b=document.querySelector('button[type="submit"]')||[...document.querySelectorAll('button')].find(x=>/masuk|login/i.test(x.innerText));if(b)b.click();});
  await new Promise(r=>setTimeout(r,4000)); console.log('ZEVWEB abis login',p.url());
}
async function pastikanLogin(p){await p.goto(WEB+'/dashboard',{waitUntil:'domcontentloaded',timeout:60000});if(/login|auth/.test(p.url()))await loginDiPage(p);}
async function bikinTopupZev(order){
  const br=await getBrowser(); const p=await br.newPage();
  await p.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
  try{
    await pastikanLogin(p); await p.goto(WEB+'/topup',{waitUntil:'domcontentloaded',timeout:60000});
    await new Promise(r=>setTimeout(r,2500));
    let inp=await p.$('input[name="amount"],input[name="nominal"],input[type="number"],input[placeholder*="1000"],input[placeholder*="Nominal" i],input[placeholder*="Minimal" i]');
    if(!inp)inp=await p.$('input:not([type="hidden"])');
    if(inp){await inp.click({clickCount:3});await p.keyboard.type(String(order.harga));}
    await new Promise(r=>setTimeout(r,1000));
    await p.evaluate(()=>{const s=[...document.querySelectorAll('*')].filter(x=>/QRIS/i.test(x.innerText||'')&&!/khusus/i.test(x.innerText||''));const el=s[s.length-1];if(el){(el.closest('label')||el.closest('div')||el).click();el.click();}});
    await new Promise(r=>setTimeout(r,1000));
    await p.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(x=>/topup|bayar|lanjut|buat|proses|konfirmasi/i.test(x.innerText||''));if(b)b.click();});
    await p.waitForFunction(()=>/\/topup\/TOP/i.test(location.href),{timeout:30000}).catch(()=>{});
    console.log('ZEVWEB url bayar',p.url()); await new Promise(r=>setTimeout(r,2500));
    const d=await p.evaluate(()=>{const imgs=[...document.querySelectorAll('img')].map(i=>i.src);const qr=imgs.find(s=>/qr|qris/i.test(s))||imgs[imgs.length-1]||'';const m=document.documentElement.innerHTML.match(/000201[0-9A-Za-z.\-]+/);return{qr_url:qr,qr_string:m?m[0]:''};});
    const tp=new URL(p.url()).pathname;
    if(!/\/topup\/TOP/i.test(tp))throw new Error('Gagal ke halaman bayar, nyangkut di '+p.url());
    return{topupPath:tp,qr_url:d.qr_url,qr_string:d.qr_string};
  }finally{await p.close().catch(()=>{});}
}
async function cekTopupPaid(order){
  try{const br=await getBrowser();const p=await br.newPage();
    await p.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
    await pastikanLogin(p); await p.goto(WEB+order.topupPath,{waitUntil:'domcontentloaded',timeout:60000});
    await new Promise(r=>setTimeout(r,1500)); const t=(await p.evaluate(()=>document.body.innerText||'')).toLowerCase();
    await p.close().catch(()=>{});
    if(/menunggu pembayaran|belum dibayar/.test(t)&&!/berhasil|lunas/.test(t))return false;
    return /berhasil|lunas|paid|success|selesai/.test(t);
  }catch(e){return false;}
}
async function nomerinApi(m,p,b,e={}){const r=await fetch(NOMERIN_URL+p,{method:m,headers:{'Authorization':'Bearer '+NOMERIN_KEY,'Content-Type':'application/json',...e},body:b?JSON.stringify(b):undefined,signal:AbortSignal.timeout(30000)});return r.json().catch(()=>({success:false}));}
async function getWAOffer(){
  if(offerCache&&Date.now()-offerCacheTime<300000)return offerCache;
  const s=await nomerinApi('GET','/v1/services');const sv=(s.data||[]).find(x=>(x.name||x.code||'').toLowerCase().includes('what
