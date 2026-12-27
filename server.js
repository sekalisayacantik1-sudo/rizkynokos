const express = require('express');
const path = require('path');
const crypto = require('crypto');
const app = express();
const ZEVAL_BASE = 'https://api.zevaldigital.com';
const ZEVAL_ID = process.env.ZEVAL_SECRET_ID;
const ZEVAL_KEY = process.env.ZEVAL_SECRET_KEY;
const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY;
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const orders = new Map();
let offerCache = null, offerCacheTime = 0;
const md5 = s => crypto.createHash('md5').update(s).digest('hex');

async function zevalApi(p, data = {}, signPart = '') {
  const body = { ...data, secret_id: ZEVAL_ID, signature: md5(ZEVAL_ID + ':' + ZEVAL_KEY + (signPart ? ':' + signPart : '')) };
  const res = await fetch(ZEVAL_BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const json = await res.json().catch(() => ({ status: 'error', message: 'HTTP ' + res.status }));
  console.log('ZEVAL', p, res.status, JSON.stringify(json).slice(0, 800));
  return json;
}
function cariQR(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const cari = (o) => {
    let out = {};
    for (const k in o) {
      const v = o[k], lk = k.toLowerCase();
      if (typeof v === 'string' && (lk.includes('qr') || lk.includes('qris') || lk.includes('pay_url') || lk.includes('image'))) out[k] = v;
      else if (v && typeof v === 'object') out = { ...out, ...cari(v) };
    }
    return out;
  };
  return cari(obj);
}
async function zevalBikinTopup(order) {
  const ref = order.id;
  const tries = [
    ['/v1/topup/create', { amount: order.harga, ref_id: ref, payment_method: 'qris', method: 'QRIS' }],
    ['/v1/deposit/create', { amount: order.harga, ref_id: ref, payment_method: 'qris', method: 'QRIS' }],
    ['/v1/topup', { amount: order.harga, ref_id: ref, payment_method: 'qris' }],
    ['/v1/deposit', { amount: order.harga, ref_id: ref, payment_method: 'qris' }]
  ];
  for (const [p, d] of tries) {
    try {
      const r = await zevalApi(p, d, ref);
      const qr = cariQR(r);
      const adaQR = Object.values(qr).some(v => v && v.length > 5);
      const refBalik = r.ref_id || r.trx_id || r.invoice_id || r.id || (r.data && (r.data.ref_id || r.data.trx_id || r.data.id)) || ref;
      if (adaQR || r.status === 'success' || r.success === true) {
        return { res: r, qr, zevalRef: String(refBalik) };
      }
      console.log('ZEVAL TOPUP belum ada QR di', p, 'lanjut coba endpoint lain');
    } catch(e) { console.log('ZEVAL TOPUP ERROR', p, e.message); }
  }
  return null;
}
async function zevalCekPaid(order) {
  if (!order.zevalRef) return false;
  const tries = [
    ['/v1/topup/status', { ref_id: order.zevalRef }],
    ['/v1/deposit/status', { ref_id: order.zevalRef }],
    ['/v1/transaction/status', { ref_id: order.zevalRef }]
  ];
  for (const [p, d] of tries) {
    try {
      const r = await zevalApi(p, d, order.zevalRef);
      const s = String((r.data && (r.data.status || r.data.state)) || r.status || r.state || '').toLowerCase();
      if (['paid','success','settled','lunas','berhasil'].includes(s)) return true;
    } catch(e) {}
  }
  return false;
}

async function nomerinApi(method, p, body, extra = {}) {
  const res = await fetch(NOMERIN_URL + p, { method, headers: { 'Authorization': 'Bearer ' + NOMERIN_KEY, 'Content-Type': 'application/json', ...extra }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const json = await res.json().catch(() => ({ success: false, error: { message: 'HTTP ' + res.status } }));
  console.log('NOMERIN', method, p, res.status, JSON.stringify(json).slice(0, 500));
  return json;
}
async function getWAOffer() {
  if (offerCache && Date.now() - offerCacheTime < 5 * 60 * 1000) return offerCache;
  const sRes = await nomerinApi('GET', '/v1/services');
  const services = sRes.data || [];
  const svc = services.find(x => (x.name||x.code||'').toLowerCase().includes('whatsapp') || (x.code||'').toLowerCase() === 'wa') || services[0];
  const cRes = await nomerinApi('GET', '/v1/countries?service_id=' + svc.id);
  const countries = cRes.data || [];
  const country = countries.find(x => (x.name||'').toLowerCase().includes('indonesia')) || countries.find(x => x.id == 6) || countries[0];
  const oRes = await nomerinApi('GET', `/v1/offers?service_id=${svc.id}&country_id=${country.id}`);
  const offers = oRes.data || [];
  offers.sort((a,b) => (a.price||0) - (b.price||0));
  offerCache = { service_id: svc.id, country_id: country.id, price: offers[0].price };
  offerCacheTime = Date.now();
  return offerCache;
}
async function ensureNomerin(order) {
  if (!NOMERIN_KEY || order.nomerinId) return;
  try {
    const offer = await getWAOffer();
    const res = await nomerinApi('POST', '/v1/orders', { service_id: offer.service_id, country_id: offer.country_id, price: offer.price, external_id: order.id }, { 'Idempotency-Key': order.id });
    const d = res.data || res;
    if (d && d.id) { order.nomerinId = d.id; order.number = d.number || null; order.otp_code = d.otp_code || null; order.nomerin_status = d.status; }
  } catch(e){ console.log('NOMERIN ERROR', e.message); }
}
async function refreshNomerin(order) {
  if (!order.nomerinId) return ensureNomerin(order);
  try {
    const res = await nomerinApi('GET', '/v1/orders/' + order.nomerinId);
    const d = res.data || res;
    if (d) { order.number = d.number || order.number; order.otp_code = d.otp_code || order.otp_code; order.nomerin_status = d.status; }
  } catch(e){}
}

app.post('/api/create', async (req, res) => {
  try {
    const { produk, harga, wa } = req.body || {};
    const amount = Number(harga);
    if (!produk || !amount || !wa) return res.status(400).json({ error: 'produk, harga, wa wajib' });
    if (!ZEVAL_ID || !ZEVAL_KEY) return res.status(500).json({ error: 'ZEVAL_SECRET_ID / ZEVAL_SECRET_KEY belum diisi di Railway' });
    const id = 'RIZKY-' + Date.now();
    const order = { id, produk, harga: amount, wa, status: 'pending', zevalRef: null, qr_url: '', qr_string: '', total_bayar: amount, number: null, otp_code: null, nomerinId: null, nomerin_status: null };
    const hasil = await zevalBikinTopup(order);
    if (!hasil) return res.status(502).json({ error: 'Zeval belum kasih QRIS, cek Logs Railway', orderId: id });
    order.zevalRef = hasil.zevalRef;
    order.qr_url = hasil.qr.qr_url || hasil.qr.qris_url || hasil.qr.url || hasil.qr.image || '';
    order.qr_string = hasil.qr.qr_string || hasil.qr.qris || '';
    order.total_bayar = hasil.res.total || hasil.res.amount_total || (hasil.res.data && hasil.res.data.total) || amount;
    orders.set(id, order);
    console.log('ORDER DIBUAT', id, order);
    res.json({ orderId: id, qr_url: order.qr_url, pay_url: order.qr_url, qr_string: order.qr_string, total_bayar: order.total_bayar, expires_at: '' });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/status/:id', async (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.json({ status: 'not_found' });
  if (order.status !== 'paid') {
    try { if (await zevalCekPaid(order)) order.status = 'paid'; } catch(e){}
  }
  if (order.status === 'paid') { await ensureNomerin(order); await refreshNomerin(order); }
  res.json({ status: order.status, order });
});

app.post('/webhook/zeval', async (req, res) => {
  console.log('WEBHOOK ZEVAL:', JSON.stringify(req.body));
  const b = req.body || {};
  const ref = b.ref_id || b.trx_id || b.invoice_id || (b.data && b.data.ref_id);
  if (ref && orders.has(ref)) { orders.get(ref).status = 'paid'; ensureNomerin(orders.get(ref)); }
  res.json({ ok: true });
});
app.post('/webhook/nomerin', (req, res) => {
  console.log('WEBHOOK NOMERIN:', JSON.stringify(req.body));
  const o = (req.body && req.body.order) || {};
  if (o.external_id && orders.has(o.external_id)) {
    const order = orders.get(o.external_id);
    order.number = o.number || order.number; order.otp_code = o.otp_code || order.otp_code; order.nomerin_status = o.status;
  }
  res.json({ ok: true });
});
app.get('/api/debug-zeval', async (req, res) => {
  try {
    const bal = await zevalApi('/v1/balance', {}, '');
    const prod = await zevalApi('/v1/products', {}, '');
    res.json({ balance: bal, products_sample: JSON.stringify(prod).slice(0, 2000) });
  } catch(e){ res.json({ error: e.message }); }
});
app.get('/api/debug-nomerin', async (req, res) => {
  try { res.json({ balance: await nomerinApi('GET', '/v1/balance'), offer: await getWAOffer() }); }
  catch(e){ res.json({ error: e.message }); }
});
app.listen(process.env.PORT || 3000, () => console.log('Jalan', process.env.PORT || 3000));
