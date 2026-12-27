const express = require('express');
const path = require('path');
const app = express();
const WEB = 'https://zevaldigital.com';
const ZEVAL_EMAIL = process.env.ZEVAL_EMAIL;
const ZEVAL_PASS = process.env.ZEVAL_PASSWORD;
const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY;
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const orders = new Map();
let offerCache = null, offerCacheTime = 0;
let browser = null;

async function getBrowser(){
  if(browser && browser.isConnected()) return browser;
  const chromium = require('@sparticuz/chromium');
  const puppeteer = require('puppeteer-core');
  browser = await puppeteer.launch({
    args: [...chromium.args, '--no-sandbox','--disable-setuid-sandbox'],
    executablePath: await chromium.executablePath(),
    headless: chromium.headless,
  });
  console.log('BROWSER JALAN');
  return browser;
}
async function tungguCloudflare(page){
  for(let i=0;i<30;i++){
    const ada = await page.evaluate(()=>{
      return !!document.querySelector('input[name="email"],input[type="email"],input[placeholder*="mail" i],input[placeholder*="Email" i]');
    }).catch(()=>false);
    if(ada) return true;
    console.log('ZEVWEB tunggu cloudflare...', await page.title().catch(()=>''));
    await new Promise(r=>setTimeout(r,1500));
  }
  return false;
}
async function loginDiPage(page){
  await page.goto(WEB+'/auth/login', {waitUntil:'domcontentloaded', timeout:60000});
  await tungguCloudflare(page);
  const emailSel = 'input[name="email"],input[type="email"],input[placeholder*="mail" i]';
  await page.waitForSelector(emailSel, {timeout:30000});
  await page.type(emailSel, ZEVAL_EMAIL||'', {delay:50});
  const passSel = 'input[name="password"],input[type="password"]';
  await page.waitForSelector(passSel, {timeout:10000});
  await page.type(passSel, ZEVAL_PASS||'', {delay:50});
  await page.evaluate(()=>{
    const b = document.querySelector('button[type="submit"]') || [...document.querySelectorAll('button')].find(x=>/masuk|login/i.test(x.innerText));
    if(b) b.click();
  });
  await new Promise(r=>setTimeout(r,4000));
  console.log('ZEVWEB abis login url:', page.url());
}
async function pastikanLogin(page){
  await page.goto(WEB+'/dashboard', {waitUntil:'domcontentloaded', timeout:60000});
  await tungguCloudflare(page);
  console.log('ZEVWEB dashboard:', page.url());
  if(/login|auth/.test(page.url())) await loginDiPage(page);
}
async function bikinTopupZev(order){
  const br = await getBrowser();
  const page = await br.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  try{
    await pastikanLogin(page);
    await page.goto(WEB+'/topup', {waitUntil:'domcontentloaded', timeout:60000});
    await tungguCloudflare(page);
    console.log('ZEVWEB halaman topup:', page.url(), (await page.content()).slice(0,1000));
    // isi nominal
    const input = await page.$('input[name="amount"],input[name="nominal"],input[type="number"],input[placeholder*="1000"],input[placeholder*="Nominal" i]');
    if(input){ await input.click({clickCount:3}); await input.type(String(order.harga)); }
    await new Promise(r=>setTimeout(r,1000));
    // pilih QRIS
    await page.evaluate(()=>{
      const el = [...document.querySelectorAll('*')].find(x=>x.children.length===0 && /QRIS/i.test(x.innerText||'') && !/khusus/i.test(x.innerText||''));
      if(el){ (el.closest('label')||el.closest('div')||el).click(); el.click(); }
    });
    await new Promise(r=>setTimeout(r,1000));
    // klik tombol buat topup
    await page.evaluate(()=>{
      const b = [...document.querySelectorAll('button')].find(x=>/topup|bayar|lanjut|buat|proses|konfirmasi/i.test(x.innerText||''));
      if(b) b.click();
    });
    // tunggu URL /topup/TOP...
    await page.waitForFunction(()=>/\/topup\/TOP/i.test(location.href), {timeout:30000}).catch(()=>{});
    console.log('ZEVWEB url bayar:', page.url());
    await new Promise(r=>setTimeout(r,3000));
    const data = await page.evaluate(()=>{
      const imgs = [...document.querySelectorAll('img')].map(i=>i.src);
      const qrImg = imgs.find(s=>/qr|qris/i.test(s)) || imgs[imgs.length-1] || '';
      const txt = document.body.innerText||'';
      const m = txt.match(/000201[0-9A-Za-z.\-]+/) || document.documentElement.innerHTML.match(/000201[0-9A-Za-z.\-]+/);
      return {qr_url:qrImg, qr_string:m?m[0]:'', html:document.documentElement.innerHTML.slice(0,2000)};
    });
    console.log('ZEVWEB QR:', data);
    const topupPath = new URL(page.url()).pathname;
    if(!/\/topup\/TOP/i.test(topupPath)) throw new Error('Gagal ke halaman bayar, URL: '+page.url());
    return {topupPath, qr_url:data.qr_url, qr_string:data.qr_string};
  } finally { await page.close().catch(()=>{}); }
}
async function cekTopupPaid(order){
  try{
    const br = await getBrowser();
    const page = await br.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
    await pastikanLogin(page);
    await page.goto(WEB+order.topupPath, {waitUntil:'domcontentloaded', timeout:60000});
    await new Promise(r=>setTimeout(r,2000));
    const t = (await page.evaluate(()=>document.body.innerText||'')).toLowerCase();
    console.log('ZEVWEB cek bayar:', t.slice(0,400));
    await page.close().catch(()=>{});
    if(/menunggu pembayaran|belum dibayar/.test(t) && !/berhasil|lunas/.test(t)) return false;
    return /pembayaran berhasil|pembayaran lunas|topup berhasil|berhasil|lunas|paid|success|selesai/.test(t);
  }catch(e){ console.log('ZEVWEB cek err', e.message); return false; }
}

async function nomerinApi(method,p,body,extra={}){
  const res = await fetch(NOMERIN_URL+p,{method,headers:{'Authorization':'Bearer '+NOMERIN_KEY,'Content-Type':'application/json',...extra},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
  const json = await res.json().catch(()=>({success:false}));
  console.log('NOMERIN',method,p,res.status,JSON.stringify(json).slice(0,400));
  return json;
}
async function getWAOffer(){
  if(offerCache && Date.now()-offerCacheTime<5*60*1000) return offerCache;
  const s = await nomerinApi('GET','/v1/services'); const services=s.data||[];
  const svc=services.find(x=>(x.name||x.code||'').toLowerCase().includes('whatsapp'))||services[0];
  const c = await nomerinApi('GET','/v1/countries?service_id='+svc.id); const countries=c.data||[];
  const country=countries.find(x=>(x.name||'').toLowerCase().includes('indonesia'))||countries[0];
  const o = await nomerinApi('GET',`/v1/offers?service_id=${svc.id}&country_id=${country.id}`); const offers=o.data||[];
  offers.sort((a,b)=>(a.price||0)-(b.price||0));
  offerCache={service_id:svc.id,country_id:country.id,price:offers[0].price}; offerCacheTime=Date.now(); return offerCache;
}
async function ensureNomerin(order){
  if(!NOMERIN_KEY||order.nomerinId) return;
  try{ const offer=await getWAOffer(); const r=await nomerinApi('POST','/v1/orders',{service_id:offer.service_id,country_id:offer.country_id,price:offer.price,external_id:order.id},{'Idempotency-Key':order.id}); const d=r.data||r; if(d&&d.id){order.nomerinId=d.id;order.number=d.number||null;order.otp_code=d.otp_code||null;order.nomerin_status=d.status;} }catch(e){console.log('NOMERIN ERR',e.message);}
}
async function refreshNomerin(order){
  if(!order.nomerinId) return ensureNomerin(order);
  try{ const r=await nomerinApi('GET','/v1/orders/'+order.nomerinId); const d=r.data||r; if(d){order.number=d.number||order.number;order.otp_code=d.otp_code||order.otp_code;order.nomerin_status=d.status;} }catch(e){}
}

app.post('/api/create', async (req,res)=>{
  try{
    const {produk,harga,wa}=req.body||{}; const amount=Number(harga);
    if(!produk||!amount||!wa) return res.status(400).json({error:'produk, harga, wa wajib'});
    if(!ZEVAL_EMAIL||!ZEVAL_PASS) return res.status(500).json({error:'ZEVAL_EMAIL / ZEVAL_PASSWORD belum diisi di Railway'});
    const id='RIZKY-'+Date.now();
    const order={id,produk,harga:amount,wa,status:'pending',topupPath:null,qr_url:'',qr_string:'',total_bayar:amount,number:null,otp_code:null,nomerinId:null,nomerin_status:null};
    const hasil=await bikinTopupZev(order);
    order.topupPath=hasil.topupPath; order.qr_url=hasil.qr_url; order.qr_string=hasil.qr_string;
    if(order.qr_string && !order.qr_url) order.qr_url='https://api.qrserver.com/v1/create-qr-code/?size=400x400&data='+encodeURIComponent(order.qr_string);
    orders.set(id,order);
    res.json({orderId:id,qr_url:order.qr_url,pay_url:order.qr_url,qr_string:order.qr_string,total_bayar:order.total_bayar,expires_at:'',topupPath:order.topupPath});
  }catch(e){ console.log('CREATE ERR',e); res.status(500).json({error:e.message}); }
});
app.get('/api/status/:id', async (req,res)=>{
  const order=orders.get(req.params.id); if(!order) return res.json({status:'not_found'});
  if(order.status!=='paid'){ if(await cekTopupPaid(order)) order.status='paid'; }
  if(order.status==='paid'){ await ensureNomerin(order); await refreshNomerin(order); }
  res.json({status:order.status,order});
});
app.post('/webhook/nomerin',(req,res)=>{ const o=(req.body&&req.body.order)||{}; if(o.external_id&&orders.has(o.external_id)){const or=orders.get(o.external_id);or.number=o.number||or.number;or.otp_code=o.otp_code||or.otp_code;or.nomerin_status=o.status;} res.json({ok:true}); });
app.listen(process.env.PORT||3000,()=>console.log('Jalan',process.env.PORT||3000));
