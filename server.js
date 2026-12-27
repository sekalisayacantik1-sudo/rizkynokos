const express = require('express');
const path = require('path');
const app = express();

const API_URL = 'https://api-pg.autogopay.site';
const API_KEY = process.env.QRIS_API_KEY;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const orders = new Map();

async function qrisApi(method, p, body) {
  const res = await fetch(API_URL + p, {
    method,
    headers: { 'X-API-Key': API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const json = await res.json().catch(() => ({ success: false, message: 'HTTP ' + res.status }));
  console.log('API QRIS:', res.status, JSON.stringify(json).slice(0, 500));
  return json;
}

app.post('/api/create', async (req, res) => {
  try {
    const { produk, harga, wa } = req.body || {};
    const amount = Number(harga);
    if (!produk || !amount || !wa) return res.status(400).json({ error: 'produk, harga, wa wajib diisi' });

    const id = 'RIZKY-' + Date.now();
    const txRes = await qrisApi('POST', '/qris', { amount, merchant_ref: id });
    const tx = txRes.data || txRes;

    if (!tx || (!tx.qr_url && !tx.qr_string)) {
      return res.status(502).json({ error: 'Gagal buat QRIS', detail: txRes });
    }

    orders.set(id, {
      id,
      produk,
      harga: amount,
      wa,
      status: 'pending',
      txId: tx.id || tx.qris_id || null,
      qr_url: tx.qr_url || '',
      pay_url: tx.pay_url || '',
      qr_string: tx.qr_string || '',
      expires_at: tx.expires_at_iso || tx.expires_at || ''
    });

    res.json({
      orderId: id,
      qr_url: tx.qr_url || '',
      pay_url: tx.pay_url || '',
      qr_string: tx.qr_string || '',
      expires_at: tx.expires_at_iso || tx.expires_at || ''
    });
  } catch (e) {
    console.log('CREATE ERROR', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/status/:id', async (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.json({ status: 'not_found' });
  if (order.status === 'paid') return res.json({ status: 'paid', order });

  if (order.txId) {
    try {
      const txRes = await qrisApi('GET', '/qris/' + order.txId);
      const tx = txRes.data || txRes;
      const st = (tx.status || tx.state || '').toLowerCase();
      if (st === 'paid' || st === 'success' || st === 'settled' || tx.paid === true) {
        order.status = 'paid';
      }
    } catch (e) {}
  }
  res.json({ status: order.status, order });
});

app.post('/webhook', (req, res) => {
  console.log('WEBHOOK MASUK:', JSON.stringify(req.body));
  const body = req.body || {};
  const ref = body.merchant_ref || body.reference || body.order_id || body.ref;
  const txId = body.id || body.transaction_id || body.qris_id;
  let found = null;
  if (ref && orders.has(ref)) found = orders.get(ref);
  if (!found) {
    for (const o of orders.values()) if (o.txId && o.txId === txId) found = o;
  }
  if (found) found.status = 'paid';
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Jalan di port', PORT));
