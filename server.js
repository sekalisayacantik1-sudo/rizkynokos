const express = require('express');
const path = require('path');
const crypto = require('crypto');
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

function jarBaru(){ return new Map(); }
function cookieStr(jar){ return [...jar.entries()].map(([k,v])=>k+'='+v).join('; '); }
function simpanCookie(jar, res){
  const sc = res.headers.get('set-cookie');
  if(!sc) return;
  sc.split(/,(?=[^;]+=)/).forEach(part=>{
    const m = part.trim().match(/^([^=]+)=([^;]*)/);
    if(m) jar.set(m[1].trim(), m[2].trim());
  });
}
function ambilCsrf(html){
  let m = html.match(/name=["']_token["'][^>]*value=["']([^"']+)/i) || html.match(/name=["']csrf_token["'][^>]*value=["']([^"']+)/i) || html.match(/csrf-token["'][^>]*content=["']([^"']+)/i) || html.match(/["']csrfToken["']\s*:\s*["']([^"']+)/i);
  return m ? m[1] : '';
}
async function zevFetch(jar, url, opts={}){
  const headers = { 'User-Agent':'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', ...(opts.headers||{}) };
  const c = cookieStr(jar); if(c) headers.Cookie = c;
  const res = await fetch(url, { redirect:'manual', ...opts, headers });
  simpanCookie(jar, res);
  const text = await res.text().catch(()=> '');
  console.log('ZEVWEB', opts.method||'GET', url.replace(WEB,''), res.status, 'loc:', res.headers.get('location')||'', text.slice(0,300).replace(/\s+/g,' '));
  return { res, text, loc: res.headers.get('location')||'' };
}
async function loginZeval(jar){
  const cobaLogin = ['/login','/auth/login','/masuk'];
  for(const p of cobaLogin){
    const g = await zevFetch(jar, WEB+p);
    if(g.res.status===404) continue;
    const csrf = ambilCsrf(g.text);
    console.log('ZEVWEB csrf login', p, csrf ? csrf.slice(0,8)+'...' : 'KOSONG', g.text.slice(0,500));
    const body = new URLSearchParams();
    if(csrf) body.set('_token', csrf);
    body.set('email', ZEVAL_EMAIL||''); body.set('password', ZEVAL_PASS||'');
    const l = await zevFetch(jar, WEB+p, { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body: body.toString() });
    console.log('ZEVWEB login hasil', p, l.res.status, l.loc, l.text.slice(0,500));
    const cek = await zevFetch(jar, WEB+'/dashboard');
    console.log('ZEVWEB cek dashboard', cek.res.status, cek.loc, cek.text.slice(0,300));
    if(cek.res.status===200 && !cek.loc.includes('login')) return true;
    if(l.loc && !l.loc.includes('login')) return true;
  }
  return false;
}
async function bikinTopupZev(order){
  const jar = jarBaru();
  const ok = await loginZeval(jar);
  console.log('ZEVWEB login ok?', ok);
  const g = await zevFetch(jar, WEB+'/topup');
  console.log('ZEVWEB halaman topup', g.text.slice(0,1500));
  const csrf = ambilCsrf(g.text);
  const tries = [
    ['/topup', { amount: order.harga, nominal: order.harga, payment_method:'qris', payment:'qris', method:'qris', metode:'qris' }],
    ['/topup/create', { amount: order.harga, nominal: order.harga, payment_method:'qris', payment:'qris', method:'qris' }]
  ];
  for(const [p,fields] of tries){
    const body = new URLSearchParams();
    if(csrf) body.set('_token', csrf);
    Object.entries(fields).forEach(([k,v])=>body.set(k,String(v)));
    const r = await zevFetch(jar, WEB+p, { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body: body.toString() });
    let urlTopup = r.loc || '';
    const m = r.text.match(/\/topup\/([A-Za-z0-9\-_]+)/);
    if(m) urlTopup = '/topup/'+m[1];
    if(!urlTopup.includes('/topup/') || urlTopup==='/topup') continue;
    const full = urlTopup.startsWith('http') ? urlTopup : WEB+urlTopup;
    const hal = await zevFetch(jar, full);
    console.log('ZEVWEB halaman bayar', hal.text.slice(0,2000));
    const imgs = [...hal.text.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map(x=>x[1]);
    console.log('ZEVWEB imgs', imgs);
    const qrImg = imgs.find(s=>/qr|qris|bayar|payment|topup/i.test(s)) || imgs[imgs.length-1] || '';
    const qrStrM = hal.text.match(/000201[0-9A-Za-z.\-]+/);
    return { jar, topupPath: new URL(full).pathname, qr_url: qrImg.startsWith('http')?qrImg:(qrImg?WEB+qrImg:''), qr_string: qrStrM?qrStrM[0]:'', html: hal.text };
  }
  return null;
}
async function cekTopupPaid(order){
  if(!order.jar || !order.topupPath) return false;
  try{
    const hal = await zevFetch(order.jar, WEB+order.topupPath);
    const t = hal.text.toLowerCase();
    if(/menunggu pembayaran|belum dibayar|pending/.test(t) && !/berhasil|lunas/.test(t)) return false;
    if(/pembayaran berhasil|pembayaran lunas|topup berhasil|selesai|paid|success/.test(t)) return true;
  }catch(e){}
  return false;
}

async function nomerinApi(method, p, body, extra={}){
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
    const order={id,produk,harga:amount,wa,status:'pending',jar:null,topupPath:null,qr_url:'',qr_string:'',total_bayar:amount,number:null,otp_code:null,nomerinId:null,nomerin_status:null};
    const hasil=await bikinTopupZev(order);
    if(!hasil) return res.status(502).json({error:'Bot Zeval gagal bikin QRIS, cek Logs Railway ZEVWEB',orderId:id});
    order.jar=hasil.jar; order.topupPath=hasil.topupPath; order.qr_url=hasil.qr_url; order.qr_string=hasil.qr_string;
    orders.set(id,order);
    res.json({orderId:id,qr_url:order.qr_url,pay_url:order.qr_url,qr_string:order.qr_string,total_bayar:order.total_bayar,expires_at:''});
  }catch(e){ res.status(500).json({error:e.message}); }
});
app.get('/api/status/:id', async (req,res)=>{
  const order=orders.get(req.params.id); if(!order) return res.json({status:'not_found'});
  if(order.status!=='paid'){ try{ if(await cekTopupPaid(order)) order.status='paid'; }catch(e){} }
  if(order.status==='paid'){ await ensureNomerin(order); await refreshNomerin(order); }
  const {jar,...aman}=order; res.json({status:order.status,order:aman});
});
app.post('/webhook/nomerin',(req,res)=>{ const o=(req.body&&req.body.order)||{}; if(o.external_id&&orders.has(o.external_id)){const or=orders.get(o.external_id);or.number=o.number||or.number;or.otp_code=o.otp_code||or.otp_code;or.nomerin_status=o.status;} res.json({ok:true}); });
app.listen(process.env.PORT||3000,()=>console.log('Jalan',process.env.PORT||3000));
