const express = require('express');
const path = require('path');
const app = express();
const WEB = 'https://zevaldigital.com';
const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY;
const ambil = (...n) => { for (const x of n) if (process.env[x]) return process.env[x]; return ''; };
const ZEVAL_EMAIL = ambil('ZEVAL_EMAIL','ZEVAL_ID','EMAIL','USERNAME');
const ZEVAL_PASS  = ambil('ZEVAL_PASSWORD','ZEVAL_PASS','PASSWORD');
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const orders = new Map();
let offerCache=null, offerCacheTime=0, browser=null;

async function getBrowser(){
  if(browser && browser.isConnected()) return browser;
  const chromium = require('@sparticuz/chromium');
  const puppeteer = require('puppeteer-core');
  browser = await puppeteer.launch({args:[...chromium.args,'--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--single-process'], executablePath:await chromium.executablePath(), headless:chromium.headless||true});
  console.log('BROWSER JALAN');
  return browser;
}
async function tungguEmail(page){
  for(let i=0;i<25;i++){
    const ada = await page.evaluate(()=>!!document.querySelector('input[name="email"],input[type="email"],input[placeholder*="mail" i],input[placeholder*="Email"]')).catch(()=>false);
    if(ada) return true;
    await new Promise(r=>setTimeout(r,1500));
  }
  return false;
}
async function loginDiPage(page){
  await page.goto(WEB+'/auth/login',{waitUntil:'domcontentloaded',timeout:60000});
  await tungguEmail(page);
  const emailSel='input[name="email"],input[type="email"],input[placeholder*="mail" i]';
  await page.waitForSelector(emailSel,{timeout:30000});
  await page.click(emailSel);
  await page.type(emailSel,ZEVAL_EMAIL||'',{delay:40});
  const passSel='input[name="password"],input[type="password"]';
  await page.click(passSel);
  await page.type(passSel,ZEVAL_PASS||'',{delay:40});
  await page.evaluate(()=>{const b=document.querySelector('button[type="submit"]')||[...document.querySelectorAll('button')].find(x=>/masuk|login/i.test(x.innerText)); if(b)b.click();});
  await new Promise(r=>setTimeout(r,4000));
  console.log('ZEVWEB abis login',page.url());
}
async function pastikanLogin(page){
  await page.goto(WEB+'/dashboard',{waitUntil:'domcontentloaded',timeout:60000});
  if(/login|auth/.test(page.url())) await loginDiPage(page);
}
async function bikinTopupZev(order){
  const br=await getBrowser(); const page=await br.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
  try{
    await pastikanLogin(page);
    await page.goto(WEB+'/topup',{waitUntil:'domcontentloaded',timeout:60000});
    await new Promise(r=>setTimeout(r,2500));
    // isi nominal, fallback ke input pertama kalau selector meleset
    let input = await page.$('input[name="amount"],input[name="nominal"],input[type="number"],input[placeholder*="1000"],input[placeholder*="Nominal" i],input[placeholder*="Minimal" i]');
    if(!input) input = await page.$('input:not([type="hidden"])');
    if(input){ await input.click({clickCount:3}); await page.keyboard.type(String(order.harga)); await page.evaluate(el=>{el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));}, input); }
    await new Promise(r=>setTimeout(r,1000));
    // pilih QRIS, klik barisnya
    await page.evaluate(()=>{
      const semua=[...document.querySelectorAll('*')].filter(x=>/QRIS/i.test(x.innerText||'') && !/khusus/i.test(x.innerText||''));
      const el=semua[semua.length-1];
      if(el){(el.closest('label')||el.closest('div')||el).click(); el.click();}
    });
    await new Promise(r=>setTimeout(r,1000));
    await page.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(x=>/topup|bayar|lanjut|buat|proses|konfirmasi/i.test(x.innerText||'')); if(b)b.click();});
    await page.waitForFunction(()=>/\/topup\/TOP/i.test(location.href),{timeout:30000}).catch(()=>{});
    console.log('ZEVWEB url bayar',page.url());
    await new Promise(r=>setTimeout(r,2500));
    const data=await page.evaluate(()=>{const imgs=[...document.querySelectorAll('img')].map(i=>i.src); const qr=imgs.find(s=>/qr|qris/i.test(s))||imgs[imgs.length-1]||''; const m=document.documentElement.innerHTML.match(/000201[0-9A-Za-z.\-]+/); return{qr_url:qr,qr_string:m?m[0]:''};});
    const topupPath=new URL(page.url()).pathname;
    if(!/\/topup\/TOP/i.test(topupPath)) throw new Error('Gagal ke halaman bayar, nyangkut di '+page.url());
    return{topupPath,qr_url:data.qr_url,qr_string:data.qr_string};
  }finally{await page.close().catch(()=>{});}
}
async function cekTopupPaid(order){
  try{
    const br=await getBrowser(); const page=await br.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
    await pastikanLogin(page);
    await page.goto(WEB+order.topupPath,{waitUntil:'domcontentloaded',timeout:60000});
    await new Promise(r=>setTimeout(r,1500));
    const t=(await page.evaluate(()=>document.body.innerText||'')).toLowerCase();
    await page.close().catch(()=>{});
    if(/menunggu pembayaran|belum dibayar/.test(t)&&!/berhasil|lunas/.test(t)) return false;
    return /pembayaran berhasil|pembayaran lunas|topup berhasil|berhasil|lunas|paid|success|selesai/.test(t);
  }catch(e){return false;}
}
async function nomerinApi(method,p,body,extra={}){
  const res=await fetch(NOMERIN_URL+p,{method,headers:{'Authorization':'Bearer '+NOMERIN_KEY,'Content-Type':'application/json',...extra},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
  return res.json().catch(()=>({success:false}));
}
async function getWAOffer(){
  if(offerCache&&Date.now()-offerCacheTime<5*60*1000) return offerCache;
  const s=await nomerinApi('GET','/v1/services'); const sv=(s.data||[]).find(x=>(x.name||x.code||'').toLowerCase().includes('whatsapp'))||s.data?.[0];
  const c=await nomerinApi('GET','/v1/countries?service_id='+sv.id); const co=(c.data||[]).find(x=>(x.name||'').toLowerCase().includes('indonesia'))||c.data?.[0];
  const o=await nomerinApi('GET',`/v1/offers?service_id=${sv.id}&country_id=${co.id}`); const off=o.data||[]; off.sort((a,b)=>(a.price||0)-(b.price||0));
  offerCache={service_id:sv.id,country_id:co.id,price:off[0].price}; offerCacheTime=Date.now(); return offerCache;
}
async function ensureNomerin(order){
  if(!NOMERIN_KEY||order.nomerinId) return;
  try{const o=await getWAOffer(); const r=await nomerinApi('POST','/v1/orders',{service_id:o.service_id,country_id:o.country_id,price:o.price,external_id:order.id},{'Idempotency-Key':order.id}); const d=r.data||r; if(d?.id){order.nomerinId=d.id;order.number=d.number||null;order.otp_code=d.otp_code||null;order.nomerin_status=d.status;}}catch(e){}
}
async function refreshNomerin(order){
  if(!order.nomerinId) return ensureNomerin(order);
  try{const r=await nomerinApi('GET','/v1/orders/'+order.nomerinId); const d=r.data||r; if(d){order.number=d.number||order.number;order.otp_code=d.otp_code||order.otp_code;order.nomerin_status=d.status;}}catch(e){}
}

app.get('/debug', async (req,res)=>{
  let browserStatus='belum dicoba';
  try{ const br=await getBrowser(); browserStatus='OK '+await br.version(); }catch(e){ browserStatus='GAGAL: '+e.message; }
  res.json({emailAda:!!ZEVAL_EMAIL, passwordAda:!!ZEVAL_PASS, nomerinAda:!!NOMERIN_KEY, browser:browserStatus});
});
app.get('/debug-zeval', async (req,res)=>{
  const steps=[];
  const br=await getBrowser(); const page=await br.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
  try{
    await page.goto(WEB+'/auth/login',{waitUntil:'domcontentloaded',timeout:60000});
    await tungguEmail(page);
    steps.push({step:'halaman login', url:page.url(), judul:await page.title(), adaEmail:await page.evaluate(()=>!!document.querySelector('input[type="email"],input[name="email"]'))});
    await loginDiPage(page);
    steps.push({step:'abis login', url:page.url()});
    await page.goto(WEB+'/topup',{waitUntil:'domcontentloaded',timeout:60000});
    await new Promise(r=>setTimeout(r,2000));
    const info=await page.evaluate(()=>({url:location.href, judul:document.title, teks:document.body.innerText.slice(0,400), tombol:[...document.querySelectorAll('button')].map(b=>b.innerText.trim()).slice(0,10), input:[...document.querySelectorAll('input')].map(i=>i.placeholder||i.name||i.type)}));
    steps.push({step:'halaman topup', ...info});
  }catch(e){ steps.push({step:'error', pesan:e.message, url:page.url()}); }
  await page.close().catch(()=>{});
  res.json(steps);
});
app.post('/api/create', async (req,res)=>{
  try{
    const {produk,harga,wa}=req.body||{}; const amount=Number(harga);
    if(!produk||!amount||!wa) return res.status(400).json({error:'Isi produk, harga, nomor WA dulu'});
    if(!ZEVAL_EMAIL||!ZEVAL_PASS) return res.status(500).json({error:'ZEVAL_EMAIL / ZEVAL_PASSWORD belum diisi. Buka /debug'});
    const id='RIZKY-'+Date.now();
    const order={id,produk,harga:amount,wa,status:'pending',topupPath:null,qr_url:'',qr_string:'',total_bayar:amount,number:null,otp_code:null,nomerinId:null,nomerin_status:null};
    const hasil=await bikinTopupZev(order);
    order.topupPath=hasil.topupPath; order.qr_url=hasil.qr_url; order.qr_string=hasil.qr_string;
    if(order.qr_string&&!order.qr_url) order.qr_url='https://api.qrserver.com/v1/create-qr-code/?size=400x400&data='+encodeURIComponent(order.qr_string);
    orders.set(id,order);
    res.json({orderId:id,qr_url:order.qr_url,pay_url:order.qr_url,qr_string:order.qr_string,total_bayar:amount,topupPath:order.topupPath});
  }catch(e){console.log('CREATE ERR',e.message); res.status(500).json({error:e.message});}
});
app.get('/api/status/:id', async (req,res)=>{
  const order=orders.get(req.params.id); if(!order) return res.json({status:'not_found'});
  if(order.status!=='paid'&&await cekTopupPaid(order)) order.status='paid';
  if(order.status==='paid'){await ensureNomerin(order); await refreshNomerin(order);}
  res.json({status:order.status,order});
});
app.post('/webhook/nomerin',(req,res)=>{const o=req.body?.order||{}; if(o.external_id&&orders.has(o.external_id)){const or=orders.get(o.external_id); or.number=o.number||or.number; or.otp_code=o.otp_code||or.otp_code; or.nomerin_status=o.status;} res.json({ok:true});});
app.listen(process.env.PORT||3000,()=>console.log('Jalan',process.env.PORT||3000));
