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
  const puppeteer = require('puppeteer-core');
  browser = await puppeteer.launch({
    args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--single-process'],
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless: true
  });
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
    let input = await page.$('input[name="amount"],input[name="nominal"],input[type="number"],input[placeholder*="1000"],input[placeholder*="Nominal" i],input[placeholder*="Minimal" i]');
    if(!input) input = await page.$('input:not([type="hidden"])');
    if(input){ await input.click({clickCount:3}); await page.keyboard.type(String(order.harga)); await page.evaluate(el=>{el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));}, input); }
    await new Promise(r=>setTimeout(r,1000));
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
  const res=await fetch(NOMERIN_URL+p,{method,headers:{'Authorization':'Bearer '+NOMERIN_KEY,'Content
