const express = require('express');
const path = require('path');
const app = express();
const WEB = 'https://zevaldigital.com';
const API = 'https://api.zevaldigital.com';
const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY;
const ambil = (...n) => { for (const x of n) if (process.env[x]) return process.env[x]; return ''; };
const ZEVAL_EMAIL = ambil('ZEVAL_EMAIL','ZEVAL_ID','ZEVAL_USERNAME','EMAIL','USERNAME');
const ZEVAL_PASS  = ambil('ZEVAL_PASSWORD','ZEVAL_PASS','PASSWORD','ZEVAL_KEY');
const ZEVAL_PIN   = ambil('ZEVAL_PIN','PIN');
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const orders = new Map();
let offerCache=null, offerCacheTime=0;

async function jpost(url, body, token){
  const r = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json', ...(token?{Authorization:'Bearer '+token}:{})}, body:JSON.stringify(body), signal:AbortSignal.timeout(20000)});
  const t = await r.text(); let j={}; try{j=JSON.parse(t)}catch(e){}
  console.log('API', url, r.status, t.slice(0,300));
  return {status:r.status, j, t};
}
function cariQR(obj, out={}){
  if(!obj || typeof obj!=='object') return out;
  for(const [k,v] of Object.entries(obj)){
    if(typeof v==='string'){
      if(/qr|pay|checkout|invoice/i.test(k) && /^https?:\/\//.test(v)) out.qr_url = out.qr_url||v;
      if(v.startsWith('000201')) out.qr_string = out.qr_string||v;
    } else if(typeof v==='object') cariQR(v, out);
  }
  return out;
}
async function loginAPI(){
  const tries = [
    [API+'/v1/auth/login', {email:ZEVAL_EMAIL, password:ZEVAL_PASS}],
    [API+'/v1/auth/login', {username:ZEVAL_EMAIL, password:ZEVAL_PASS}],
    [WEB+'/api/v1/auth/login', {email:ZEVAL_EMAIL, password:ZEVAL_PASS}],
    [WEB+'/api/login', {email:ZEVAL_EMAIL, password:ZEVAL_PASS}],
    [API+'/v1/login', {email:ZEVAL_EMAIL, password:ZEVAL_PASS}],
  ];
  for(const [u,b] of tries){
    try{
      const r = await jpost(u, {...b, ...(ZEVAL_PIN?{pin:ZEVAL_PIN}:{})});
      const tok = r.j?.data?.token || r.j?.data?.access_token || r.j?.token || r.j?.access_token;
      if(tok) return tok;
    }catch(e){ console.log('loginAPI err', e.message); }
  }
  return '';
}
async function bikinViaAPI(order){
  const token = await loginAPI();
  if(!token) throw new Error('Login API Zeval gagal. Buka /debug-login buat cek');
  order.token = token;
  const tries = [API+'/v1/topup', API+'/v1/wallet/topup', API+'/v1/deposit', WEB+'/api/v1/topup', WEB+'/api/topup'];
  for(const u of tries){
    const r = await jpost(u, {amount:order.harga, nominal:order.harga, payment_method:'qris', method:'qris'}, token);
    const qr = cariQR(r.j);
    const id = r.j?.data?.id || r.j?.data?.topup_id || r.j?.id || '';
    if(qr.qr_url || qr.qr_string) return {...qr, topupId:String(id||'')};
  }
  throw new Error('Bikin topup API gagal, endpoint belum ketemu');
}
async function nomerinApi(method,p,body,extra={}){
  const res = await fetch(NOMERIN_URL+p,{method,headers:{'Authorization':'Bearer '+NOMERIN_KEY,'Content-Type':'application/json',...extra},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
  const json = await res.json().catch(()=>({success:false}));
  console.log('NOMERIN',method,p,res.status,JSON.stringify(json).slice(0,300));
  return json;
}
async function getWAOffer(){
  if(offerCache && Date.now()-offerCacheTime<5*60*1000) return offerCache;
  const s=await nomerinApi('GET','/v1/services'); const sv=(s.data||[]).find(x=>(x.name||x.code||'').toLowerCase().includes('whatsapp'))||s.data?.[0];
  const c=await nomerinApi('GET','/v1/countries?service_id='+sv.id); const co=(c.data||[]).find(x=>(x.name||'').toLowerCase().includes('indonesia'))||c.data?.[0];
  const o=await nomerinApi('GET',`/v1/offers?service_id=${sv.id}&country_id=${co.id}`); const off=o.data||[]; off.sort((a,b)=>(a.price||0)-(b.price||0));
  offerCache={service_id:sv.id,country_id:co.id,price:off[0].price}; offerCacheTime=Date.now(); return offerCache;
}
async function ensureNomerin(order){
  if(!NOMERIN_KEY||order.nomerinId) return;
  try{ const o=await getWAOffer(); const r=await nomerinApi('POST','/v1/orders',{service_id:o.service_id,country_id:o.country_id,price:o.price,external_id:order.id},{'Idempotency-Key':order.id}); const d=r.data||r; if(d?.id){order.nomerinId=d.id;order.number=d.number||null;order.otp_code=d.otp_code||null;order.nomerin_status=d.status;} }catch(e){console.log(e.message)}
}
async function refreshNomerin(order){
  if(!order.nomerinId) return ensureNomerin(order);
  try{ const r=await nomerinApi('GET','/v1/orders/'+order.nomerinId); const d=r.data||r; if(d){order.number=d.number||order.number;order.otp_code=d.otp_code||order.otp_code;order.nomerin_status=d.status;} }catch(e){}
}

app.get('/debug', async (req,res)=>{
  let webStatus='-';
  try{ const r=await fetch(WEB+'/auth/login'); webStatus=r.status; }catch(e){ webStatus=e.message; }
  res.json({emailAda:!!ZEVAL_EMAIL, emailDepan:ZEVAL_EMAIL?ZEVAL_EMAIL.slice(0,3)+'***':'BELUM DIISI', passwordAda:!!ZEVAL_PASS, pinAda:!!ZEVAL_PIN, nomerinAda:!!NOMERIN_KEY, webZevalStatus:webStatus, pesan:!ZEVAL_EMAIL||!ZEVAL_PASS?'ZEVAL_EMAIL / ZEVAL_PASSWORD belum ada di Railway Variables':'Variable aman, tinggal test order'});
});
app.get('/debug-login', async (req,res)=>{
  const coba = [
    [API+'/v1/auth/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [API+'/api/v1/auth/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [API+'/v1/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [WEB+'/api/v1/auth/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [WEB+'/api/auth/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [WEB+'/api/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [WEB+'/api/v1/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [WEB+'/api/user/login', {email:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [API+'/v1/auth/login', {username:ZEVAL_EMAIL,password:ZEVAL_PASS}],
    [WEB+'/api/login', {username:ZEVAL_EMAIL,password:ZEVAL_PASS}],
  ];
  const hasil=[];
  for(const [u,b] of coba){
    try{
      const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(8000)});
      const t=await r.text();
      hasil.push({url:u.replace(WEB,'WEB').replace(API,'API'), status:r.status, isi:t.slice(0,180)});
    }catch(e){ hasil.push({url:u, error:e.message}); }
  }
  res.json(hasil);
});
app.post('/api/create', async (req,res)=>{
  try{
    const {produk,harga,wa}=req.body||{}; const amount=Number(harga);
    if(!produk||!amount||!wa) return res.status(400).json({error:'Isi produk, harga, nomor WA dulu'});
    if(!ZEVAL_EMAIL||!ZEVAL_PASS) return res.status(500).json({error:'ZEVAL_EMAIL / ZEVAL_PASSWORD belum diisi. Buka /debug'});
    const id='RIZKY-'+Date.now();
    const order={id,produk,harga:amount,wa,status:'pending',qr_url:'',qr_string:'',total_bayar:amount,number:null,otp_code:null,nomerinId:null,nomerin_status:null,token:'',topupId:''};
    const qr=await bikinViaAPI(order);
    order.qr_url=qr.qr_url||''; order.qr_string=qr.qr_string||''; order.topupId=qr.topupId||'';
    if(order.qr_string && !order.qr_url) order.qr_url='https://api.qrserver.com/v1/create-qr-code/?size=400x400&data='+encodeURIComponent(order.qr_string);
    orders.set(id,order);
    res.json({orderId:id, qr_url:order.qr_url, pay_url:order.qr_url, qr_string:order.qr_string, total_bayar:amount});
  }catch(e){ console.log('CREATE ERR',e.message); res.status(500).json({error:e.message}); }
});
app.get('/api/status/:id', async (req,res)=>{
  const order=orders.get(req.params.id); if(!order) return res.json({status:'not_found'});
  if(order.status!=='paid' && order.token && order.topupId){
    try{ const r=await fetch(`${API}/v1/topup/${order.topupId}`,{headers:{Authorization:'Bearer '+order.token}}); const j=await r.json().catch(()=>({})); const s=JSON.stringify(j).toLowerCase(); if(/paid|success|lunas|berhasil/.test(s) && !/pending|menunggu/.test(s)) order.status='paid'; }catch(e){}
  }
  if(order.status==='paid'){ await ensureNomerin(order); await refreshNomerin(order); }
  res.json({status:order.status, order});
});
app.post('/webhook/nomerin',(req,res)=>{ const o=req.body?.order||{}; if(o.external_id&&orders.has(o.external_id)){const or=orders.get(o.external_id); or.number=o.number||or.number; or.otp_code=o.otp_code||or.otp_code; or.nomerin_status=o.status;} res.json({ok:true}); });
app.listen(process.env.PORT||3000,()=>console.log('Jalan',process.env.PORT||3000));
