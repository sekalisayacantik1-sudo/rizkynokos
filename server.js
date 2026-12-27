const express = require('express');
const path = require('path');
const app = express();
const API_URL = 'https://api-pg.autogopay.site';
const API_KEY = process.env.QRIS_API_KEY;
const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY;
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const orders = new Map();
let offerCache = null, offerCacheTime = 0;

async function qrisApi(method, p, body) {
  const res = await fetch(API_URL + p, { method, headers: { 'X-API-Key': API_KEY, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const json = await res.json().catch(() => ({ success: false, message: 'HTTP ' + res.status }));
  console.log('QRIS API:', res.status, JSON.stringify(json).slice(0,400));
  return json;
}
async function nomerinApi(method, p, body, extra = {}) {
  const res = await fetch(NOMERIN_URL + p, { method, headers: { 'Authorization': 'Bearer ' + NOMERIN_KEY, 'Content-Type': 'application/json', ...extra }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const json = await res.json().catch(() => ({ success: false, error: { message: 'HTTP ' + res.status } }));
  console.log('NOMERIN', method, p, res.status, JSON.stringify(json).slice(0,500));
  return json;
}
async function getWAOffer() {
  if (offerCache && Date.now() - offerCacheTime < 5 * 60 * 1000) return offerCache;
  const sRes = await nomerinApi('GET', '/v1/services');
  const services = sRes.data || sRes.services || [];
  const svc = services.find(x => (x.name||x.code||'').toLowerCase().includes('whatsapp') || (x.code||'').toLowerCase() === 'wa') || services[0];
  const cRes = await nomerinApi('GET', '/v1/countries?service_id=' + svc.id);
  const countries = cRes.data || cRes.countries || [];
  const country = countries.find(x => (x.name||'').toLowerCase().includes('indonesia')) || countries.find(x => x.id == 6) || countries[0];
  const oRes = await nomerinApi('GET', `/v1/offers?service_id=${svc.id}&country_id=${country.id}`);
  const offers = oRes.data || oRes.offers || [];
  offers.sort((a,b) => (a.price||0) - (b.price||0));
  const offer = offers[0];
  if (!offer) throw new Error('Offer WA Indo kosong');
  offerCache = { service_id: svc.id, country_id: country.id, price: offer.price, service_name: svc.name, country_name: country.name };
  offerCacheTime = Date.now();
  return offerCache;
}
async function ensureNomerin(order) {
  if (!NOMERIN_KEY || order.nomerinId || order.nomerin_status === 'failed' || order.nomerin_status === 'refunded') return;
  try {
    const offer = await getWAOffer();
    console.log('Pakai offer', offer, 'jual', order.harga);
    const res = await nomerinApi('POST', '/v1/orders', { service_id: offer.service_id, country_id: offer.country_id, price: offer.price, external_id: order.id }, { 'Idempotency-Key': order.id });
    const d = res.data || res;
    if (d && d.id) { order.nomerinId = d.id; order.number = d.number || null; order.otp_code = d.otp_code || null; order.nomerin_status = d.status; }
    else console.log('Gagal order Nomerin', res);
  } catch(e){ console.log('NOMERIN ORDER ERROR', e.message); }
}
async function refreshNomerin(order) {
  if (!order.nomerinId) return ensureNomerin(order);
  try {
    const res = await nomerinApi('GET', '/v1/orders/' + order.nomerinId);
    const d = res.data || res;
    if (d) { order.number = d.number || order.number; order.otp_code = d.otp_code || order.otp_code; order.nomerin_status = d.status; order.expires_at_nomerin = d.expires_at; }
  } catch(e){}
}

app.post('/api/create', async (req, res) => {
  try {
    const { produk, harga, wa } = req.body || {};
    const amount = Number(harga);
    if (!produk || !amount || !wa) return res.status(400).json({ error: 'produk, harga, wa wajib' });
    const id = 'RIZKY-' + Date.now();
    const txRes = await qrisApi('POST', '/qris', { amount, merchant_ref: id });
    const tx = txRes.data || txRes;
    if (!tx || (!tx.qr_url && !tx.qr_string)) return res.status(502).json({ error: 'Gagal buat QRIS', detail: txRes });
    orders.set(id, { id, produk, harga: amount, wa, status: 'pending', txId: tx.id || null, qr_url: tx.qr_url || '', pay_url: tx.pay_url || '', number: null, otp_code: null, nomerinId: null, nomerin_status: null });
    res.json({ orderId: id, qr_url: tx.qr_url || '', pay_url: tx.pay_url || '', qr_string: tx.qr_string || '', expires_at: tx.expires_at_iso || tx.expires_at || '' });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/status/:id', async (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.json({ status: 'not_found' });
  if (order.status !== 'paid' && order.txId) {
    try {
      const txRes = await qrisApi('GET', '/qris/' + order.txId);
      const tx = txRes.data || txRes;
      const st = (tx.status || '').toLowerCase();
      if (st === 'paid' || st === 'success' || st === 'settled' || tx.paid === true) order.status = 'paid';
    } catch(e){}
  }
  if (order.status === 'paid') { await ensureNomerin(order); await refreshNomerin(order); }
  res.json({ status: order.status, order });
});

app.post('/webhook', async (req, res) => {
  console.log('WEBHOOK QRIS:', JSON.stringify(req.body));
  const body = req.body || {};
  const ref = body.merchant_ref || body.reference || body.order_id || body.ref;
  const txId = body.id || body.transaction_id || body.qris_id;
  let found = null;
  if (ref && orders.has(ref)) found = orders.get(ref);
  if (!found) for (const o of orders.values()) if (o.txId && o.txId === txId) found = o;
  if (found) { found.status = 'paid'; ensureNomerin(found); }
  res.json({ ok: true });
});

app.post('/webhook/nomerin', (req, res) => {
  console.log('WEBHOOK NOMERIN:', JSON.stringify(req.body));
  const o = (req.body && req.body.order) || {};
  const ext = o.external_id;
  if (ext && orders.has(ext)) {
    const order = orders.get(ext);
    order.nomerinId = o.id || order.nomerinId;
    order.number = o.number || order.number;
    order.otp_code = o.otp_code || order.otp_code;
    order.nomerin_status = o.status || order.nomerin_status;
  }
  res.json({ ok: true });
});

app.get('/api/debug-nomerin', async (req, res) => {
  try {
    const bal = await nomerinApi('GET', '/v1/balance');
    const offer = await getWAOffer();
    res.json({ balance: bal, offer });
  } catch(e){ res.json({ error: e.message }); }
});

app.listen(process.env.PORT || 3000, () => console.log('Jalan', process.env.PORT || 3000));
